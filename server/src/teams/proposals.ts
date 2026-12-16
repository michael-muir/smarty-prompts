// Proposed changes to team bots (#399), in DATA_DIR/gateway.db through node:sqlite: a member's edit waits here.
import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PROPOSAL_STATUSES, type Proposal, type ProposalChange, type ProposalStatus } from "../types.ts";

const SCHEMA = `CREATE TABLE IF NOT EXISTS proposals (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  by_id TEXT NOT NULL,
  change TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  status TEXT NOT NULL,
  decided_by TEXT,
  decided_at INTEGER
);
CREATE INDEX IF NOT EXISTS proposals_bot ON proposals (bot_id, created_at);`;

type Row = Record<string, unknown>;

const isStatus = (v: unknown): v is ProposalStatus =>
  typeof v === "string" && (PROPOSAL_STATUSES as readonly string[]).includes(v);

function readChange(text: string): ProposalChange {
  const v: unknown = JSON.parse(text);
  if (!v || typeof v !== "object") throw new Error("A proposal's change isn't an object");
  const c = v as Record<string, unknown>;
  const body = c.body && typeof c.body === "object" ? (c.body as Record<string, unknown>) : {};
  return { method: String(c.method), path: String(c.path ?? ""), body };
}

function fromRow(r: Row): Proposal {
  const status = isStatus(r.status) ? r.status : "pending";
  return {
    id: String(r.id),
    botId: String(r.bot_id),
    by: String(r.by_id),
    change: readChange(String(r.change)),
    createdAt: Number(r.created_at),
    status,
    ...(typeof r.decided_by === "string" ? { decidedBy: r.decided_by } : {}),
    ...(r.decided_at !== null && r.decided_at !== undefined ? { decidedAt: Number(r.decided_at) } : {}),
  };
}

export class ProposalStore {
  private readonly db: DatabaseSync;
  private readonly now: () => number;

  /** `file` ":memory:" for tests. */
  constructor(file: string, now: () => number = Date.now) {
    this.now = now;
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

  add(botId: string, by: string, change: ProposalChange): Proposal {
    const p: Proposal = { id: randomUUID(), botId, by, change, createdAt: this.now(), status: "pending" };
    this.db
      .prepare("INSERT INTO proposals (id, bot_id, by_id, change, created_at, status) VALUES (?, ?, ?, ?, ?, ?)")
      .run(p.id, botId, by, JSON.stringify(change), p.createdAt, p.status);
    return p;
  }

  get(id: string): Proposal | undefined {
    const row = this.db.prepare("SELECT * FROM proposals WHERE id = ?").get(id) as Row | undefined;
    return row ? fromRow(row) : undefined;
  }

  /** A bot's proposals, newest first. */
  list(botId: string): Proposal[] {
    const rows = this.db
      .prepare("SELECT * FROM proposals WHERE bot_id = ? ORDER BY created_at DESC, rowid DESC")
      .all(botId) as Row[];
    return rows.map(fromRow);
  }

  /** Marks a pending proposal decided; undefined when it isn't pending (decided already, or gone). */
  decide(id: string, status: Exclude<ProposalStatus, "pending">, by: string): Proposal | undefined {
    const r = this.db
      .prepare("UPDATE proposals SET status = ?, decided_by = ?, decided_at = ? WHERE id = ? AND status = 'pending'")
      .run(status, by, this.now(), id);
    return Number(r.changes) === 1 ? this.get(id) : undefined;
  }

  /** Puts an approved proposal back to pending: applying it failed. */
  reopen(id: string): void {
    this.db
      .prepare("UPDATE proposals SET status = 'pending', decided_by = NULL, decided_at = NULL WHERE id = ?")
      .run(id);
  }

  /** A deleted bot's proposals go with it. */
  removeBot(botId: string): void {
    this.db.prepare("DELETE FROM proposals WHERE bot_id = ?").run(botId);
  }
}
