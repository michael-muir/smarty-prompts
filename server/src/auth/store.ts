// Accounts, sessions, devices and pairing codes (#160), in DATA_DIR/gateway.db through node:sqlite.
// Only hashes of tokens and codes are kept. One owner account per gateway for now; the schema allows more.
import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PUSH_KINDS, type PushKind } from "../push/types.ts";
import type { Account, DevicePlatform, DeviceSummary } from "../types.ts";
import { hashToken, newPairingCode, newToken, normalizePairingCode } from "./tokens.ts";

export const COOKIE_SESSION_MS = 30 * 24 * 60 * 60 * 1000;
export const PAIRING_CODE_MS = 10 * 60 * 1000;
/** last_seen_at moves at most this often, so every request isn't a write. */
const SEEN_EVERY_MS = 60 * 1000;

export type SessionKind = "cookie" | "device";

export interface Session {
  id: string;
  accountId: string | undefined;
  kind: SessionKind;
  deviceId: string | undefined;
}

export class AuthError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** Forward-only: index i takes the database from version i to i + 1. */
const MIGRATIONS = [
  `CREATE TABLE accounts (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     name_key TEXT NOT NULL UNIQUE,
     password_hash TEXT NOT NULL,
     created_at INTEGER NOT NULL
   );
   CREATE TABLE devices (
     id TEXT PRIMARY KEY,
     account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE,
     label TEXT NOT NULL,
     platform TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     last_seen_at INTEGER NOT NULL
   );
   CREATE TABLE sessions (
     id TEXT PRIMARY KEY,
     account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE,
     token_hash TEXT NOT NULL UNIQUE,
     kind TEXT NOT NULL,
     device_id TEXT REFERENCES devices(id) ON DELETE CASCADE,
     created_at INTEGER NOT NULL,
     last_seen_at INTEGER NOT NULL,
     expires_at INTEGER
   );
   CREATE TABLE pairing_codes (
     code_hash TEXT PRIMARY KEY,
     account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE,
     created_by_session TEXT,
     expires_at INTEGER NOT NULL,
     used_at INTEGER
   );`,
  // Push notifications (#177): one registration per device, gone with the device.
  `CREATE TABLE push_registrations (
     device_id TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
     kind TEXT NOT NULL,
     target TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   );`,
];

type Row = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === "string" ? v : String(v));
const optStr = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const num = (v: unknown): number => (typeof v === "number" ? v : Number(v));
const iso = (ms: number) => new Date(ms).toISOString();

export class AuthStore {
  private readonly db: DatabaseSync;
  private readonly now: () => number;

  /** `file` ":memory:" for tests. */
  constructor(file: string, now: () => number = Date.now) {
    this.now = now;
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(file);
    if (file !== ":memory:" && process.platform !== "win32") chmodSync(file, 0o600);
    this.db.exec("PRAGMA foreign_keys = ON");
    if (file !== ":memory:") this.db.exec("PRAGMA journal_mode = WAL");
    try {
      this.migrate();
    } catch (err) {
      // Don't hold a file we can't use open (Windows would keep it locked).
      this.db.close();
      throw err;
    }
  }

  private migrate(): void {
    const version = num((this.db.prepare("PRAGMA user_version").get() as Row).user_version);
    if (version > MIGRATIONS.length) {
      throw new Error(`gateway.db is from a newer version (schema ${version}); update the gateway.`);
    }
    for (let v = version; v < MIGRATIONS.length; v++) {
      this.db.exec("BEGIN");
      try {
        this.db.exec(MIGRATIONS[v] ?? "");
        this.db.exec(`PRAGMA user_version = ${v + 1}`);
        this.db.exec("COMMIT");
      } catch (err) {
        this.db.exec("ROLLBACK");
        throw err;
      }
    }
  }

  close(): void {
    this.db.close();
  }

  // Accounts

  hasAccount(): boolean {
    return this.db.prepare("SELECT 1 FROM accounts LIMIT 1").get() !== undefined;
  }

  /** The first and only account; refused once there is one. */
  createAccount(name: string, passwordHash: string): Account {
    const clean = name.trim();
    if (!clean || clean.length > 60) throw new AuthError("Use a name of 1 to 60 characters.", 400);
    if (this.hasAccount()) throw new AuthError("This gateway already has its account.", 409);
    const id = randomUUID();
    const at = this.now();
    this.db
      .prepare("INSERT INTO accounts (id, name, name_key, password_hash, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(id, clean, clean.toLowerCase(), passwordHash, at);
    return { id, name: clean, createdAt: iso(at) };
  }

  accountByName(name: string): (Account & { passwordHash: string }) | undefined {
    const row = this.db.prepare("SELECT * FROM accounts WHERE name_key = ?").get(name.trim().toLowerCase()) as
      | Row
      | undefined;
    return row ? { ...toAccount(row), passwordHash: str(row.password_hash) } : undefined;
  }

  account(id: string): (Account & { passwordHash: string }) | undefined {
    const row = this.db.prepare("SELECT * FROM accounts WHERE id = ?").get(id) as Row | undefined;
    return row ? { ...toAccount(row), passwordHash: str(row.password_hash) } : undefined;
  }

  /** Sets a new password and ends the account's sessions except `keep`. Returns the ended session ids. */
  setPassword(accountId: string, passwordHash: string, keep?: string): string[] {
    this.db.prepare("UPDATE accounts SET password_hash = ? WHERE id = ?").run(passwordHash, accountId);
    const ended = (
      this.db
        .prepare("SELECT id FROM sessions WHERE account_id = ? AND id IS NOT ?")
        .all(accountId, keep ?? null) as Row[]
    ).map((r) => str(r.id));
    this.db.prepare("DELETE FROM sessions WHERE account_id = ? AND id IS NOT ?").run(accountId, keep ?? null);
    return ended;
  }

  // Sessions

  /** A browser session: the token goes in the cookie. */
  startCookieSession(accountId: string): { session: Session; token: string } {
    return this.startSession(accountId, "cookie", undefined, this.now() + COOKIE_SESSION_MS);
  }

  /** A new device and its bearer token. `accountId` is undefined for a device paired with no account. */
  addDevice(
    accountId: string | undefined,
    label: string,
    platform: DevicePlatform,
  ): { session: Session; token: string; deviceId: string } {
    const deviceId = randomUUID();
    const at = this.now();
    const clean = label.trim().slice(0, 60) || "Device";
    this.db
      .prepare(
        "INSERT INTO devices (id, account_id, label, platform, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(deviceId, accountId ?? null, clean, platform, at, at);
    return { ...this.startSession(accountId, "device", deviceId, undefined), deviceId };
  }

  private startSession(
    accountId: string | undefined,
    kind: SessionKind,
    deviceId: string | undefined,
    expiresAt: number | undefined,
  ): { session: Session; token: string } {
    const id = randomUUID();
    const token = newToken();
    const at = this.now();
    this.db
      .prepare(
        `INSERT INTO sessions (id, account_id, token_hash, kind, device_id, created_at, last_seen_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, accountId ?? null, hashToken(token), kind, deviceId ?? null, at, at, expiresAt ?? null);
    return { session: { id, accountId, kind, deviceId }, token };
  }

  /** The live session a token belongs to, of the given kind; notes that it was seen. */
  sessionFor(token: string, kind: SessionKind): Session | undefined {
    const row = this.db
      .prepare("SELECT * FROM sessions WHERE token_hash = ? AND kind = ?")
      .get(hashToken(token), kind) as Row | undefined;
    if (!row) return undefined;
    const at = this.now();
    if (row.expires_at !== null && row.expires_at !== undefined && num(row.expires_at) <= at) {
      this.db.prepare("DELETE FROM sessions WHERE id = ?").run(str(row.id));
      return undefined;
    }
    if (at - num(row.last_seen_at) >= SEEN_EVERY_MS) {
      this.db.prepare("UPDATE sessions SET last_seen_at = ? WHERE id = ?").run(at, str(row.id));
      if (row.device_id)
        this.db.prepare("UPDATE devices SET last_seen_at = ? WHERE id = ?").run(at, str(row.device_id));
    }
    return {
      id: str(row.id),
      accountId: optStr(row.account_id),
      kind: row.kind === "device" ? "device" : "cookie",
      deviceId: optStr(row.device_id),
    };
  }

  endSession(id: string): void {
    this.db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
  }

  // Devices

  devices(currentDeviceId?: string): DeviceSummary[] {
    return (this.db.prepare("SELECT * FROM devices ORDER BY created_at").all() as Row[]).map((r) => ({
      id: str(r.id),
      label: str(r.label),
      platform: str(r.platform) as DevicePlatform,
      createdAt: iso(num(r.created_at)),
      lastSeenAt: iso(num(r.last_seen_at)),
      current: str(r.id) === currentDeviceId,
    }));
  }

  /** Forgets a device; returns the ids of the sessions that ended, or undefined when there's no such device. */
  removeDevice(id: string): string[] | undefined {
    if (!this.db.prepare("SELECT 1 FROM devices WHERE id = ?").get(id)) return undefined;
    const ended = (this.db.prepare("SELECT id FROM sessions WHERE device_id = ?").all(id) as Row[]).map((r) =>
      str(r.id),
    );
    this.db.prepare("DELETE FROM devices WHERE id = ?").run(id);
    return ended;
  }

  // Push registrations (#177)

  /** Registers (or replaces) where a device gets its push notifications. */
  setPush(deviceId: string, kind: PushKind, target: string): void {
    if (!this.db.prepare("SELECT 1 FROM devices WHERE id = ?").get(deviceId))
      throw new AuthError("No such device.", 404);
    const at = this.now();
    this.db
      .prepare(
        `INSERT INTO push_registrations (device_id, kind, target, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(device_id) DO UPDATE SET kind = excluded.kind, target = excluded.target, updated_at = excluded.updated_at`,
      )
      .run(deviceId, kind, target, at, at);
  }

  clearPush(deviceId: string): void {
    this.db.prepare("DELETE FROM push_registrations WHERE device_id = ?").run(deviceId);
  }

  pushTargets(): { deviceId: string; kind: PushKind; target: string }[] {
    return (this.db.prepare("SELECT * FROM push_registrations ORDER BY created_at").all() as Row[]).flatMap((r) => {
      const kind = PUSH_KINDS.find((k) => k === r.kind);
      return kind ? [{ deviceId: str(r.device_id), kind, target: str(r.target) }] : [];
    });
  }

  // Pairing

  /** A one-time code, good for ten minutes. */
  newPairingCode(accountId: string | undefined, sessionId: string | undefined): { code: string; expiresAt: number } {
    const at = this.now();
    this.db.prepare("DELETE FROM pairing_codes WHERE expires_at <= ? OR used_at IS NOT NULL").run(at);
    const code = newPairingCode();
    const expiresAt = at + PAIRING_CODE_MS;
    this.db
      .prepare("INSERT INTO pairing_codes (code_hash, account_id, created_by_session, expires_at) VALUES (?, ?, ?, ?)")
      .run(hashToken(code), accountId ?? null, sessionId ?? null, expiresAt);
    return { code, expiresAt };
  }

  /** Spends a code for a new device. Refused when unknown, used or expired (all the same to the caller). */
  redeemPairingCode(
    code: string,
    label: string,
    platform: DevicePlatform,
  ): { session: Session; token: string; deviceId: string } {
    const hash = hashToken(normalizePairingCode(code));
    const at = this.now();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db.prepare("SELECT * FROM pairing_codes WHERE code_hash = ?").get(hash) as Row | undefined;
      if (!row || row.used_at !== null || num(row.expires_at) <= at) {
        throw new AuthError("That code isn't valid any more. Make a new one.", 400);
      }
      this.db.prepare("UPDATE pairing_codes SET used_at = ? WHERE code_hash = ?").run(at, hash);
      const made = this.addDevice(optStr(row.account_id), label, platform);
      this.db.exec("COMMIT");
      return made;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }
}

function toAccount(row: Row): Account {
  return { id: str(row.id), name: str(row.name), createdAt: iso(num(row.created_at)) };
}
