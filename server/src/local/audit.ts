// The local executor's audit log (#30): one JSON line per request starting and ending on the user's computer, kept in
// the helper's data folder. What ran and on whose authority, never its output.
import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";

/** The file rolls to local-audit.1.jsonl at this size, keeping one old file. */
export const AUDIT_MAX_BYTES = 5 * 1024 * 1024;

export type AuditLine =
  | { event: "start"; id: string; botId: string; kind: string; detail: Record<string, unknown>; authorizedBy: unknown }
  | {
      event: "end";
      id: string;
      botId: string;
      kind: string;
      outcome: "done" | "error" | "refused" | "cancelled";
      exitCode?: number | null;
      bytes?: number;
      outputChars?: number;
      message?: string;
      ms: number;
    };

export class AuditLog {
  readonly file: string;
  private readonly maxBytes: number;
  private readonly now: () => Date;

  constructor(dataDir: string, opts: { maxBytes?: number; now?: () => Date } = {}) {
    mkdirSync(dataDir, { recursive: true });
    this.file = join(dataDir, "local-audit.jsonl");
    this.maxBytes = opts.maxBytes ?? AUDIT_MAX_BYTES;
    this.now = opts.now ?? (() => new Date());
  }

  /** Appends a line; false (and logged) when it can't. The helper won't start a request it couldn't record. */
  write(line: AuditLine): boolean {
    try {
      this.roll();
      appendFileSync(this.file, `${JSON.stringify({ at: this.now().toISOString(), ...line })}\n`);
      return true;
    } catch (err) {
      console.error(`Couldn't write the audit log ${this.file}:`, err);
      return false;
    }
  }

  private roll(): void {
    let size = 0;
    try {
      size = statSync(this.file).size;
    } catch {
      return; // no log yet
    }
    if (size >= this.maxBytes) renameSync(this.file, join(this.file, "..", "local-audit.1.jsonl"));
  }
}
