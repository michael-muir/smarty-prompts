// Accounts, sessions, devices and pairing codes (#160), in DATA_DIR/gateway.db through node:sqlite.
// Only hashes of tokens, codes and invites are kept. One team per gateway (#283): the first account is its owner.
import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PUSH_KINDS, type PushKind } from "../push/types.ts";
import {
  type Account,
  type DevicePlatform,
  type DeviceSummary,
  type InviteSummary,
  type OwnedKind,
  ROLES,
  type Role,
  type Sharing,
  VISIBILITIES,
} from "../types.ts";
import { hashToken, newPairingCode, newToken, normalizePairingCode } from "./tokens.ts";

export const COOKIE_SESSION_MS = 30 * 24 * 60 * 60 * 1000;
export const PAIRING_CODE_MS = 10 * 60 * 1000;
export const INVITE_MS = 7 * 24 * 60 * 60 * 1000;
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
  // Teams (#283): a role per account (the oldest is the owner) and single-use invite links.
  `ALTER TABLE accounts ADD COLUMN role TEXT NOT NULL DEFAULT 'member';
   UPDATE accounts SET role = 'owner' WHERE id = (SELECT id FROM accounts ORDER BY created_at, rowid LIMIT 1);
   CREATE TABLE invites (
     id TEXT PRIMARY KEY,
     token_hash TEXT NOT NULL UNIQUE,
     created_by TEXT REFERENCES accounts(id) ON DELETE SET NULL,
     created_at INTEGER NOT NULL,
     expires_at INTEGER NOT NULL,
     used_at INTEGER,
     used_by TEXT,
     revoked_at INTEGER
   );`,
  // Ownership and sharing (#284). Something with no row belongs to the owner and is private (see teams/sharing.ts),
  // which is how existing bots, computers, routines, library items and group chats migrate.
  `CREATE TABLE ownership (
     kind TEXT NOT NULL,
     id TEXT NOT NULL,
     owner_id TEXT,
     visibility TEXT NOT NULL,
     PRIMARY KEY (kind, id)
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

  /** The first account, the team's owner; refused once there is one. Others join by invite. */
  createAccount(name: string, passwordHash: string): Account {
    if (this.hasAccount()) throw new AuthError("This gateway already has its account.", 409);
    return this.insertAccount(name, passwordHash, "owner");
  }

  private insertAccount(name: string, passwordHash: string, role: Role): Account {
    const clean = name.trim();
    if (!clean || clean.length > 60) throw new AuthError("Use a name of 1 to 60 characters.", 400);
    if (this.db.prepare("SELECT 1 FROM accounts WHERE name_key = ?").get(clean.toLowerCase())) {
      throw new AuthError("Someone already has that name. Pick another.", 409);
    }
    const id = randomUUID();
    const at = this.now();
    this.db
      .prepare("INSERT INTO accounts (id, name, name_key, password_hash, created_at, role) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, clean, clean.toLowerCase(), passwordHash, at, role);
    return { id, name: clean, createdAt: iso(at), role };
  }

  /** Everyone on the team, oldest first. */
  people(): Account[] {
    return (this.db.prepare("SELECT * FROM accounts ORDER BY created_at, rowid").all() as Row[]).map(toAccount);
  }

  /** The owner's account id, once there is one. */
  ownerId(): string | undefined {
    const row = this.db.prepare("SELECT id FROM accounts WHERE role = 'owner' LIMIT 1").get() as Row | undefined;
    return row ? str(row.id) : undefined;
  }

  /** Changes a role. The owner's role can't change, and nobody else can become owner. */
  setRole(id: string, role: Role): Account {
    const person = this.account(id);
    if (!person) throw new AuthError("No such person.", 404);
    if (person.role === "owner" || role === "owner") throw new AuthError("The owner's role can't change.", 400);
    this.db.prepare("UPDATE accounts SET role = ? WHERE id = ?").run(role, id);
    return { id: person.id, name: person.name, createdAt: person.createdAt, role };
  }

  /** Removes a person with their sessions and devices; returns the ended session ids. The owner can't be removed. */
  removePerson(id: string): string[] {
    const person = this.account(id);
    if (!person) throw new AuthError("No such person.", 404);
    if (person.role === "owner") throw new AuthError("The owner can't be removed.", 400);
    const ended = (
      this.db
        .prepare(
          "SELECT id FROM sessions WHERE account_id = ? OR device_id IN (SELECT id FROM devices WHERE account_id = ?)",
        )
        .all(id, id) as Row[]
    ).map((r) => str(r.id));
    this.db.exec("BEGIN");
    try {
      this.db.prepare("DELETE FROM devices WHERE account_id = ?").run(id);
      this.db.prepare("DELETE FROM accounts WHERE id = ?").run(id);
      // What they owned passes to the team's owner, as it was shared or private, so nothing is lost or left open.
      this.db.prepare("UPDATE ownership SET owner_id = ? WHERE owner_id = ?").run(this.ownerId() ?? null, id);
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
    return ended;
  }

  // Ownership (#284)

  /** The stored owner and visibility of something, if any was stored. */
  ownership(kind: OwnedKind, id: string): Sharing | undefined {
    const row = this.db.prepare("SELECT * FROM ownership WHERE kind = ? AND id = ?").get(kind, id) as Row | undefined;
    if (!row) return undefined;
    return {
      ownerId: optStr(row.owner_id) ?? null,
      visibility: VISIBILITIES.find((v) => v === row.visibility) ?? "private",
    };
  }

  setOwnership(kind: OwnedKind, id: string, sharing: Sharing): void {
    this.db
      .prepare(
        `INSERT INTO ownership (kind, id, owner_id, visibility) VALUES (?, ?, ?, ?)
         ON CONFLICT(kind, id) DO UPDATE SET owner_id = excluded.owner_id, visibility = excluded.visibility`,
      )
      .run(kind, id, sharing.ownerId, sharing.visibility);
  }

  /** Forgets the ownership of something that's gone; `prefix` also drops ids starting with it (a bot's items). */
  dropOwnership(kind: OwnedKind, id: string, prefix = false): void {
    if (prefix) {
      this.db.prepare("DELETE FROM ownership WHERE kind = ? AND substr(id, 1, ?) = ?").run(kind, id.length, id);
    } else this.db.prepare("DELETE FROM ownership WHERE kind = ? AND id = ?").run(kind, id);
  }

  // Invites (#283)

  /** A single-use invite link token, good for seven days. Only its hash is kept. */
  newInvite(createdBy: string | undefined): { invite: InviteSummary; token: string } {
    const at = this.now();
    const id = randomUUID();
    const token = newToken();
    const expiresAt = at + INVITE_MS;
    this.db
      .prepare("INSERT INTO invites (id, token_hash, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?)")
      .run(id, hashToken(token), createdBy ?? null, at, expiresAt);
    return { invite: { id, createdAt: iso(at), expiresAt: iso(expiresAt), createdBy: createdBy ?? null }, token };
  }

  /** Invites still open: not used, revoked or expired. */
  invites(): InviteSummary[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM invites WHERE used_at IS NULL AND revoked_at IS NULL AND expires_at > ? ORDER BY created_at",
      )
      .all(this.now()) as Row[];
    return rows.map((r) => ({
      id: str(r.id),
      createdAt: iso(num(r.created_at)),
      expiresAt: iso(num(r.expires_at)),
      createdBy: optStr(r.created_by) ?? null,
    }));
  }

  /** Revokes an open invite; false when there's no such open invite. */
  revokeInvite(id: string): boolean {
    const r = this.db
      .prepare("UPDATE invites SET revoked_at = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL")
      .run(this.now(), id);
    return Number(r.changes) > 0;
  }

  /** Whether an invite token can still be used (for the sign-up screen). */
  inviteOpen(token: string): boolean {
    const row = this.db.prepare("SELECT * FROM invites WHERE token_hash = ?").get(hashToken(token)) as Row | undefined;
    return !!row && row.used_at === null && row.revoked_at === null && num(row.expires_at) > this.now();
  }

  /** Spends an invite for a new member account. Unknown, used, revoked and expired all read the same. */
  joinWithInvite(token: string, name: string, passwordHash: string): Account {
    const hash = hashToken(token);
    const at = this.now();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db.prepare("SELECT * FROM invites WHERE token_hash = ?").get(hash) as Row | undefined;
      if (!row || row.used_at !== null || row.revoked_at !== null || num(row.expires_at) <= at) {
        throw new AuthError("This invite link doesn't work any more. Ask for a new one.", 400);
      }
      const account = this.insertAccount(name, passwordHash, "member");
      this.db.prepare("UPDATE invites SET used_at = ?, used_by = ? WHERE token_hash = ?").run(at, account.id, hash);
      this.db.exec("COMMIT");
      return account;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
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

  /** Devices: all of them, or one person's when `accountId` is given. */
  devices(currentDeviceId?: string, accountId?: string): DeviceSummary[] {
    const rows = (
      accountId === undefined
        ? this.db.prepare("SELECT * FROM devices ORDER BY created_at").all()
        : this.db.prepare("SELECT * FROM devices WHERE account_id = ? ORDER BY created_at").all(accountId)
    ) as Row[];
    return rows.map((r) => ({
      id: str(r.id),
      label: str(r.label),
      platform: str(r.platform) as DevicePlatform,
      createdAt: iso(num(r.created_at)),
      lastSeenAt: iso(num(r.last_seen_at)),
      current: str(r.id) === currentDeviceId,
    }));
  }

  /** Forgets a device; returns the ids of the sessions that ended, or undefined when there's no such device. */
  removeDevice(id: string, accountId?: string): string[] | undefined {
    const row = this.db.prepare("SELECT account_id FROM devices WHERE id = ?").get(id) as Row | undefined;
    if (!row || (accountId !== undefined && row.account_id !== accountId)) return undefined;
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

  /** Where pushes go, with each device's account (#285: a person is told only about bots they see). */
  pushTargets(): { deviceId: string; kind: PushKind; target: string; accountId: string | undefined }[] {
    const rows = this.db
      .prepare(
        `SELECT p.*, d.account_id FROM push_registrations p JOIN devices d ON d.id = p.device_id
         ORDER BY p.created_at`,
      )
      .all() as Row[];
    return rows.flatMap((r) => {
      const kind = PUSH_KINDS.find((k) => k === r.kind);
      return kind ? [{ deviceId: str(r.device_id), kind, target: str(r.target), accountId: optStr(r.account_id) }] : [];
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
  const role = ROLES.find((r) => r === row.role) ?? "member";
  return { id: str(row.id), name: str(row.name), createdAt: iso(num(row.created_at)), role };
}
