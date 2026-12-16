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
  INVITE_DAYS,
  type InviteSummary,
  type OwnedKind,
  ROLES,
  type Role,
  type Sharing,
  type TeamSettings,
  VISIBILITIES,
} from "../types.ts";
import { hashToken, newPairingCode, newToken, normalizePairingCode } from "./tokens.ts";

export const COOKIE_SESSION_MS = 30 * 24 * 60 * 60 * 1000;
export const PAIRING_CODE_MS = 10 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
export const INVITE_MS = INVITE_DAYS.default * DAY_MS;
/** An expired invite stays listed (as expired) this long, then drops off the list. */
const EXPIRED_LISTED_MS = 30 * DAY_MS;
export const DEFAULT_TEAM_NAME = "My team";
const DEFAULT_SETTINGS: TeamSettings = { invitesByAdminsOnly: true, membersEditTeamBots: false, inviteMailboxId: null };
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
  // Team polish (#398): when each person was last active, invites with a role, an address and how they were sent,
  // and the team's name and settings as JSON values by key.
  `ALTER TABLE accounts ADD COLUMN last_active_at INTEGER;
   ALTER TABLE invites ADD COLUMN role TEXT NOT NULL DEFAULT 'member';
   ALTER TABLE invites ADD COLUMN email TEXT;
   ALTER TABLE invites ADD COLUMN sent_by TEXT NOT NULL DEFAULT 'link';
   CREATE TABLE team_settings (
     key TEXT PRIMARY KEY,
     value TEXT NOT NULL
   );`,
  // Pinning and hiding a team bot are each person's own (#412); null is "not chosen".
  `CREATE TABLE bot_prefs (
     person_id TEXT NOT NULL,
     bot_id TEXT NOT NULL,
     pinned INTEGER,
     hidden INTEGER,
     PRIMARY KEY (person_id, bot_id)
   );`,
];

/** A person's own pinned and hidden choices on a team bot (#412). */
export type BotPrefs = { pinned?: boolean; hidden?: boolean };

function inviteSummary(r: Row, at: number): InviteSummary {
  return {
    id: str(r.id),
    createdAt: iso(num(r.created_at)),
    expiresAt: iso(num(r.expires_at)),
    createdBy: optStr(r.created_by) ?? null,
    role: r.role === "admin" ? "admin" : "member",
    ...(typeof r.email === "string" ? { email: r.email } : {}),
    sentBy: r.sent_by === "email" ? "email" : "link",
    expired: num(r.expires_at) <= at,
  };
}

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
    return { id, name: clean, createdAt: iso(at), role, lastActiveAt: iso(at) };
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
    const { passwordHash: _, ...view } = person;
    return { ...view, role };
  }

  /**
   * Who owns what has no recorded owner: things saved before teams, mailboxes, memories and connections kept under
   * the "owner" key, bots and other items with no ownership row. That's the team's first owner, recorded when they
   * hand the team over so they keep it all (#398); until then, the owner.
   */
  unrecordedOwnerId(): string | undefined {
    const kept = this.setting("unrecordedOwner");
    if (typeof kept === "string" && this.account(kept)) return kept;
    return this.ownerId();
  }

  /**
   * Hands the team to another person (#398); the old owner becomes an admin and keeps their own things, including
   * those they own only by being the owner (see unrecordedOwnerId). Returns the new owner.
   */
  transferOwnership(toId: string): Account {
    const to = this.account(toId);
    if (!to) throw new AuthError("No such person.", 404);
    if (to.role === "owner") throw new AuthError("They already own the team.", 400);
    const keeper = this.unrecordedOwnerId();
    this.db.exec("BEGIN");
    try {
      if (keeper) this.putSetting("unrecordedOwner", keeper);
      // Invites went out from the old owner's mailbox; the new owner picks their own.
      this.putSetting("settings", { ...this.teamSettings(), inviteMailboxId: null });
      // Ownership rows with no owner (null) are the same unrecorded things: name the keeper on them too.
      if (keeper) this.db.prepare("UPDATE ownership SET owner_id = ? WHERE owner_id IS NULL").run(keeper);
      this.db.prepare("UPDATE accounts SET role = 'admin' WHERE role = 'owner'").run();
      this.db.prepare("UPDATE accounts SET role = 'owner' WHERE id = ?").run(toId);
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
    const { passwordHash: _, ...view } = to;
    return { ...view, role: "owner" };
  }

  // Team name and settings (#398)

  private setting(key: string): unknown {
    const row = this.db.prepare("SELECT value FROM team_settings WHERE key = ?").get(key) as Row | undefined;
    if (!row) return undefined;
    try {
      return JSON.parse(str(row.value));
    } catch (err) {
      console.warn(`Team setting ${key} couldn't be read; using the default (${(err as Error).message}).`);
      return undefined;
    }
  }

  private putSetting(key: string, value: unknown): void {
    this.db
      .prepare(
        "INSERT INTO team_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(key, JSON.stringify(value));
  }

  teamName(): string {
    const name = this.setting("name");
    return typeof name === "string" && name ? name : DEFAULT_TEAM_NAME;
  }

  setTeamName(name: string): string {
    const clean = name.trim();
    if (!clean || clean.length > 60) throw new AuthError("Use a team name of 1 to 60 characters.", 400);
    this.putSetting("name", clean);
    return clean;
  }

  teamSettings(): TeamSettings {
    const v = this.setting("settings");
    const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
    return {
      invitesByAdminsOnly:
        typeof o.invitesByAdminsOnly === "boolean" ? o.invitesByAdminsOnly : DEFAULT_SETTINGS.invitesByAdminsOnly,
      membersEditTeamBots:
        typeof o.membersEditTeamBots === "boolean" ? o.membersEditTeamBots : DEFAULT_SETTINGS.membersEditTeamBots,
      inviteMailboxId: typeof o.inviteMailboxId === "string" ? o.inviteMailboxId : null,
    };
  }

  setTeamSettings(patch: Partial<TeamSettings>): TeamSettings {
    const next = { ...this.teamSettings(), ...patch };
    this.putSetting("settings", next);
    return next;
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
      // The unrecorded things pass on the same way when their keeper leaves.
      if (this.setting("unrecordedOwner") === id)
        this.db.prepare("DELETE FROM team_settings WHERE key = 'unrecordedOwner'").run();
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

  /**
   * A single-use invite token (#283), good for `days` days (#398: 1 to 30, default 7), for a role and optionally an
   * address. Only its hash is kept.
   */
  newInvite(
    createdBy: string | undefined,
    opts: { role?: InviteSummary["role"]; email?: string; days?: number } = {},
  ): { invite: InviteSummary; token: string } {
    const days = opts.days ?? INVITE_DAYS.default;
    if (!Number.isInteger(days) || days < INVITE_DAYS.min || days > INVITE_DAYS.max) {
      throw new AuthError(`Invites last ${INVITE_DAYS.min} to ${INVITE_DAYS.max} days.`, 400);
    }
    const role = opts.role ?? "member";
    const at = this.now();
    const id = randomUUID();
    const token = newToken();
    const expiresAt = at + days * DAY_MS;
    this.db
      .prepare(
        `INSERT INTO invites (id, token_hash, created_by, created_at, expires_at, role, email, sent_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'link')`,
      )
      .run(id, hashToken(token), createdBy ?? null, at, expiresAt, role, opts.email ?? null);
    const invite: InviteSummary = {
      id,
      createdAt: iso(at),
      expiresAt: iso(expiresAt),
      createdBy: createdBy ?? null,
      role,
      ...(opts.email ? { email: opts.email } : {}),
      sentBy: "link",
      expired: false,
    };
    return { invite, token };
  }

  /** Notes that the gateway emailed an invite (#398). */
  markInviteEmailed(id: string): void {
    this.db.prepare("UPDATE invites SET sent_by = 'email' WHERE id = ?").run(id);
  }

  /**
   * Invites not used or revoked: pending ones, and ones that expired in the last 30 days (marked expired, #398).
   * `createdBy` limits them to one person's.
   */
  invites(createdBy?: string): InviteSummary[] {
    const at = this.now();
    const rows = this.db
      .prepare(
        `SELECT * FROM invites WHERE used_at IS NULL AND revoked_at IS NULL AND expires_at > ?
         AND (? IS NULL OR created_by = ?) ORDER BY created_at, rowid`,
      )
      .all(at - EXPIRED_LISTED_MS, createdBy ?? null, createdBy ?? null) as Row[];
    return rows.map((r) => inviteSummary(r, at));
  }

  /**
   * A fresh token for a pending invite (same role, address and expiry), so its link can be copied again (only
   * hashes are kept). The old link stops working. Undefined when there's no such pending invite.
   */
  reissueInvite(id: string): { invite: InviteSummary; token: string } | undefined {
    const at = this.now();
    const token = newToken();
    const r = this.db
      .prepare(
        `UPDATE invites SET token_hash = ?
         WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?`,
      )
      .run(hashToken(token), id, at);
    if (Number(r.changes) === 0) return undefined;
    const row = this.db.prepare("SELECT * FROM invites WHERE id = ?").get(id) as Row | undefined;
    return row ? { invite: inviteSummary(row, at), token } : undefined;
  }

  // Personal preferences on team bots (#412): pinned and hidden, per person.

  /** This person's pinned and hidden choices, by bot id. */
  botPrefs(personId: string): Map<string, BotPrefs> {
    const rows = this.db.prepare("SELECT * FROM bot_prefs WHERE person_id = ?").all(personId) as Row[];
    const out = new Map<string, BotPrefs>();
    for (const r of rows) {
      out.set(str(r.bot_id), {
        ...(r.pinned === null ? {} : { pinned: num(r.pinned) === 1 }),
        ...(r.hidden === null ? {} : { hidden: num(r.hidden) === 1 }),
      });
    }
    return out;
  }

  /** Sets this person's pinned and/or hidden choice on a bot; what's left out stays as it was. */
  setBotPrefs(personId: string, botId: string, prefs: BotPrefs): void {
    const bit = (v: boolean | undefined) => (v === undefined ? null : v ? 1 : 0);
    this.db
      .prepare(
        `INSERT INTO bot_prefs (person_id, bot_id, pinned, hidden) VALUES (?, ?, ?, ?)
         ON CONFLICT(person_id, bot_id) DO UPDATE SET
           pinned = COALESCE(excluded.pinned, pinned), hidden = COALESCE(excluded.hidden, hidden)`,
      )
      .run(personId, botId, bit(prefs.pinned), bit(prefs.hidden));
  }

  /** Who made an invite that's still listed, or undefined. */
  inviteCreator(id: string): string | null | undefined {
    const row = this.db.prepare("SELECT created_by FROM invites WHERE id = ?").get(id) as Row | undefined;
    return row ? (optStr(row.created_by) ?? null) : undefined;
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
      const account = this.insertAccount(name, passwordHash, row.role === "admin" ? "admin" : "member");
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
    if (accountId) this.db.prepare("UPDATE accounts SET last_active_at = ? WHERE id = ?").run(at, accountId);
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
      // A person's last activity (#398), moved by any of their sessions, still at most once a minute.
      if (row.account_id)
        this.db
          .prepare("UPDATE accounts SET last_active_at = ? WHERE id = ? AND COALESCE(last_active_at, 0) <= ?")
          .run(at, str(row.account_id), at - SEEN_EVERY_MS);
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
  const active = row.last_active_at === null || row.last_active_at === undefined ? undefined : num(row.last_active_at);
  return {
    id: str(row.id),
    name: str(row.name),
    createdAt: iso(num(row.created_at)),
    role,
    ...(active === undefined ? {} : { lastActiveAt: iso(active) }),
  };
}
