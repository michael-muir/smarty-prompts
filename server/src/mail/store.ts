// Mailboxes (#280) in DATA_DIR/gateway.db through node:sqlite, keyed by the person who connected them. An IMAP
// mailbox's app password is in the secret store (keychain or encrypted file) under its secretRef, never in the table.
import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { SecretStore } from "../secrets.ts";
import { MAILBOX_KINDS, type Mailbox, type MailboxKind, type PublicMailbox } from "../types.ts";

/** A change the store refuses, with a message for the person. */
export class MailboxError extends Error {}

// Its own table, made if missing: the account store's numbered migrations aren't touched.
const SCHEMA = `CREATE TABLE IF NOT EXISTS mailboxes (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  address TEXT NOT NULL,
  secret_ref TEXT NOT NULL,
  host TEXT,
  port INTEGER,
  username TEXT,
  created_at INTEGER NOT NULL,
  checked_at INTEGER,
  smtp_host TEXT,
  smtp_port INTEGER
);
CREATE INDEX IF NOT EXISTS mailboxes_owner ON mailboxes(owner_id);`;

/** Columns added after the table was first made (#385): added to an older table when it's opened. */
const ADDED_COLUMNS = [
  ["smtp_host", "TEXT"],
  ["smtp_port", "INTEGER"],
] as const;

type Row = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === "string" ? v : String(v));
const optStr = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const optNum = (v: unknown): number | undefined =>
  typeof v === "number" || typeof v === "bigint" ? Number(v) : undefined;

function fromRow(r: Row): Mailbox {
  const kind = str(r.kind) as MailboxKind;
  const host = optStr(r.host);
  const port = optNum(r.port);
  const username = optStr(r.username);
  const checkedAt = optNum(r.checked_at);
  const smtpHost = optStr(r.smtp_host);
  const smtpPort = optNum(r.smtp_port);
  return {
    id: str(r.id),
    ownerId: str(r.owner_id),
    kind: MAILBOX_KINDS.includes(kind) ? kind : "imap",
    address: str(r.address),
    secretRef: str(r.secret_ref),
    ...(host !== undefined ? { host } : {}),
    ...(port !== undefined ? { port } : {}),
    ...(username !== undefined ? { username } : {}),
    ...(smtpHost !== undefined ? { smtpHost } : {}),
    ...(smtpPort !== undefined ? { smtpPort } : {}),
    createdAt: Number(r.created_at),
    ...(checkedAt !== undefined ? { checkedAt } : {}),
  };
}

/** A mailbox for the API: where its credential is kept isn't shown. */
export function publicMailbox(m: Mailbox): PublicMailbox {
  const { secretRef: _ref, ...rest } = m;
  return rest;
}

export const passwordRef = (id: string) => `mailbox:${id}`;
export const connectorRef = (connectorId: string) => `connector:${connectorId}`;

export class MailboxStore {
  private readonly db: DatabaseSync;
  private readonly secrets: SecretStore;

  /** `file` ":memory:" for tests. */
  constructor(file: string, secrets: SecretStore) {
    this.secrets = secrets;
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(file);
    if (file !== ":memory:" && process.platform !== "win32") chmodSync(file, 0o600);
    try {
      this.db.exec(SCHEMA);
      const have = new Set((this.db.prepare("PRAGMA table_info(mailboxes)").all() as Row[]).map((c) => str(c.name)));
      for (const [name, type] of ADDED_COLUMNS) {
        if (!have.has(name)) this.db.exec(`ALTER TABLE mailboxes ADD COLUMN ${name} ${type}`);
      }
    } catch (err) {
      this.db.close();
      throw err;
    }
  }

  close(): void {
    this.db.close();
  }

  /** A person's mailboxes, by address. */
  list(ownerId: string): Mailbox[] {
    return (
      this.db.prepare("SELECT * FROM mailboxes WHERE owner_id = ? ORDER BY address, created_at").all(ownerId) as Row[]
    ).map(fromRow);
  }

  /** A person's mailbox; another person's reads as missing. */
  get(ownerId: string, id: string): Mailbox | undefined {
    const row = this.db.prepare("SELECT * FROM mailboxes WHERE id = ? AND owner_id = ?").get(id, ownerId) as
      | Row
      | undefined;
    return row ? fromRow(row) : undefined;
  }

  /** Any mailbox by id, for the watcher (#281), which checks the routine's owner itself. */
  byId(id: string): Mailbox | undefined {
    const row = this.db.prepare("SELECT * FROM mailboxes WHERE id = ?").get(id) as Row | undefined;
    return row ? fromRow(row) : undefined;
  }

  /**
   * Saves a mailbox that signed in. The password goes to the secret store first, so a row never points at nothing;
   * a row that can't be written takes its password back out.
   */
  insert(m: Mailbox, password?: string): void {
    if (this.list(m.ownerId).some((o) => o.kind === m.kind && o.address.toLowerCase() === m.address.toLowerCase())) {
      throw new MailboxError(`${m.address} is already connected.`);
    }
    if (password !== undefined) this.secrets.set(m.secretRef, password);
    try {
      this.db
        .prepare(
          `INSERT INTO mailboxes (id, owner_id, kind, address, secret_ref, host, port, username, created_at, checked_at,
             smtp_host, smtp_port)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          m.id,
          m.ownerId,
          m.kind,
          m.address,
          m.secretRef,
          m.host ?? null,
          m.port ?? null,
          m.username ?? null,
          m.createdAt,
          m.checkedAt ?? null,
          m.smtpHost ?? null,
          m.smtpPort ?? null,
        );
    } catch (err) {
      if (password !== undefined) this.dropPassword(m);
      throw err;
    }
  }

  /** An IMAP mailbox's SMTP server for replies (#385); undefined clears it. */
  setSmtp(id: string, smtp: { host: string; port?: number } | undefined): void {
    this.db
      .prepare("UPDATE mailboxes SET smtp_host = ?, smtp_port = ? WHERE id = ? AND kind = 'imap'")
      .run(smtp?.host ?? null, smtp?.port ?? null, id);
  }

  setChecked(id: string, at: number): void {
    this.db.prepare("UPDATE mailboxes SET checked_at = ? WHERE id = ?").run(at, id);
  }

  /** An IMAP mailbox's app password; undefined for the others, or when the secret store lost it. */
  password(m: Mailbox): string | undefined {
    return m.kind === "imap" ? this.secrets.get(m.secretRef) : undefined;
  }

  /** Removes a mailbox, then its password; one the store won't drop is logged by mailbox and can't be reached. */
  remove(ownerId: string, id: string): void {
    const m = this.get(ownerId, id);
    if (!m) throw new MailboxError("That mailbox isn't connected any more.");
    this.db.prepare("DELETE FROM mailboxes WHERE id = ?").run(id);
    if (m.kind === "imap") this.dropPassword(m);
  }

  private dropPassword(m: Mailbox): void {
    try {
      this.secrets.delete(m.secretRef);
    } catch (err) {
      console.warn(`Couldn't remove mailbox ${m.id}'s password:`, err instanceof Error ? err.name : "error");
    }
  }
}
