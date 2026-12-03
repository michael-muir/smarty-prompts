// What email triggers remember (#281), in DATA_DIR/gateway.db: the emails each routine has had (so each fires once,
// kept 30 days), the runs each mailbox started (for 20 an hour), and how far each mailbox has been read.
import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** How long an email's Message-ID is remembered. */
export const SEEN_DAYS = 30;
const DAY = 24 * 60 * 60_000;

// Tables of their own, made if missing: the account store's numbered migrations aren't touched.
const SCHEMA = `CREATE TABLE IF NOT EXISTS mail_seen (
  routine_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (routine_id, message_id)
);
CREATE TABLE IF NOT EXISTS mail_fires (
  mailbox_id TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS mail_fires_mailbox ON mail_fires(mailbox_id, at);
CREATE TABLE IF NOT EXISTS mail_cursor (
  mailbox_id TEXT PRIMARY KEY,
  since INTEGER NOT NULL
);`;

export class EmailLog {
  private readonly db: DatabaseSync;

  /** `file` ":memory:" for tests. */
  constructor(file: string) {
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(file);
    if (file !== ":memory:" && process.platform !== "win32") chmodSync(file, 0o600);
    try {
      this.db.exec(SCHEMA);
    } catch (err) {
      this.db.close();
      throw err;
    }
  }

  close(): void {
    this.db.close();
  }

  seen(routineId: string, messageId: string): boolean {
    return (
      this.db.prepare("SELECT 1 FROM mail_seen WHERE routine_id = ? AND message_id = ?").get(routineId, messageId) !==
      undefined
    );
  }

  markSeen(routineId: string, messageId: string, at: number): void {
    this.db
      .prepare("INSERT OR IGNORE INTO mail_seen (routine_id, message_id, at) VALUES (?, ?, ?)")
      .run(routineId, messageId, at);
  }

  /** Runs the mailbox started since `from`. */
  firesSince(mailboxId: string, from: number): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS n FROM mail_fires WHERE mailbox_id = ? AND at >= ?")
      .get(mailboxId, from) as { n: number | bigint };
    return Number(row.n);
  }

  addFire(mailboxId: string, at: number): void {
    this.db.prepare("INSERT INTO mail_fires (mailbox_id, at) VALUES (?, ?)").run(mailboxId, at);
  }

  cursor(mailboxId: string): number | undefined {
    const row = this.db.prepare("SELECT since FROM mail_cursor WHERE mailbox_id = ?").get(mailboxId) as
      | { since: number | bigint }
      | undefined;
    return row ? Number(row.since) : undefined;
  }

  setCursor(mailboxId: string, since: number): void {
    this.db
      .prepare(
        "INSERT INTO mail_cursor (mailbox_id, since) VALUES (?, ?) ON CONFLICT(mailbox_id) DO UPDATE SET since = excluded.since",
      )
      .run(mailboxId, since);
  }

  /** Forgets Message-IDs older than 30 days and fires older than an hour. */
  prune(now: number): void {
    this.db.prepare("DELETE FROM mail_seen WHERE at < ?").run(now - SEEN_DAYS * DAY);
    this.db.prepare("DELETE FROM mail_fires WHERE at < ?").run(now - 60 * 60_000);
  }

  /** A deleted routine's or mailbox's rows. */
  forgetRoutine(routineId: string): void {
    this.db.prepare("DELETE FROM mail_seen WHERE routine_id = ?").run(routineId);
  }

  forgetMailbox(mailboxId: string): void {
    this.db.prepare("DELETE FROM mail_fires WHERE mailbox_id = ?").run(mailboxId);
    this.db.prepare("DELETE FROM mail_cursor WHERE mailbox_id = ?").run(mailboxId);
  }
}
