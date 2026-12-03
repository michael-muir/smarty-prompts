// Starts routines when matching email arrives (#281). One watch loop per mailbox in use, shared by its routines: it
// catches up on mail that came while the app was closed (one late run per routine), then waits with IMAP IDLE or
// polls every two minutes. Each email fires a routine once; a mailbox starts at most 20 runs an hour.
import { createHash } from "node:crypto";
import { type MailDeps, sourceFor } from "../mail/mailboxes.ts";
import { LIST_LIMIT, type MailSource, toSecond, type WatchOptions, watch } from "../mail/source.ts";
import type { Mailbox, MailMessage, MailSummary, Routine, RunFile } from "../types.ts";
import type { EmailLog } from "./email-log.ts";
import { emailBlock, matchesTrigger } from "./email-prompt.ts";
import { LATE_AFTER_MS } from "./scheduler.ts";
import type { RoutineStore } from "./store.ts";

/** How often the watcher looks for mailboxes to start or stop watching, and retries emails a busy bot left. */
export const SYNC_EVERY_MS = 30_000;
/** Runs one mailbox may start in an hour; the rest are skipped. */
export const RUNS_PER_HOUR = 20;
/** A mailbox that couldn't be read is tried again after this long. */
export const RETRY_AFTER_MS = 5 * 60_000;
const HOUR = 60 * 60_000;

/** Starts an email routine's run: "busy" when its bot is working, so the email waits. */
export type RunEmailRoutine = (
  routine: Routine,
  opts: { late?: true; email: { block: string; from: string; subject: string }; files?: RunFile[] },
) => "started" | "busy";

export interface EmailWatcherDeps {
  routines: RoutineStore;
  mail: MailDeps;
  log: EmailLog;
  run: RunEmailRoutine;
  /**
   * The key the routine's owner's mailboxes are stored under (#285). A routine reads only its owner's mailboxes, so a
   * routine naming someone else's mailbox never fires. Without it (tests, one person) any routine may read any.
   */
  ownerKey?: (routine: Routine) => string;
  now?: () => number;
  /** Calls `fn` every `ms`; gives back the way to stop. */
  every?: (ms: number, fn: () => void) => () => void;
  /** For tests: how a poll waits, and how long. */
  sleep?: WatchOptions["sleep"];
  pollMs?: number;
}

interface Waiting {
  routineId: string;
  mailboxId: string;
  mail: MailMessage;
  others: MailSummary[];
  since: number;
  late: boolean;
}

export class EmailWatcher {
  private readonly d: EmailWatcherDeps;
  private readonly loops = new Map<string, { controller: AbortController; done: Promise<void> }>();
  private readonly failedAt = new Map<string, number>();
  private waiting: Waiting[] = [];
  private stopTimer: (() => void) | undefined;

  constructor(deps: EmailWatcherDeps) {
    this.d = deps;
  }

  private ownsMailbox(r: Routine, mailboxOwner: string): boolean {
    return !this.d.ownerKey || this.d.ownerKey(r) === mailboxOwner;
  }

  private now(): number {
    return (this.d.now ?? Date.now)();
  }

  start(): void {
    if (this.stopTimer) return;
    const every =
      this.d.every ??
      ((ms: number, fn: () => void) => {
        const timer = setInterval(fn, ms);
        timer.unref();
        return () => clearInterval(timer);
      });
    this.stopTimer = every(SYNC_EVERY_MS, () => this.tick());
    this.tick();
  }

  /** Stops every loop; their connections close at once. */
  async stop(): Promise<void> {
    this.stopTimer?.();
    this.stopTimer = undefined;
    const loops = [...this.loops.values()];
    this.loops.clear();
    for (const l of loops) l.controller.abort();
    await Promise.all(loops.map((l) => l.done));
  }

  /** Mailboxes watched now. */
  watching(): string[] {
    return [...this.loops.keys()];
  }

  /** Emails waiting for a busy bot. */
  waitingCount(): number {
    return this.waiting.length;
  }

  /** Starts and stops loops for the mailboxes in use, and retries waiting emails. Public for tests. */
  tick(): void {
    // This runs in a timer: nothing may escape it.
    try {
      this.d.log.prune(this.now());
      this.sync();
      this.retryWaiting();
    } catch (err) {
      console.error("Email triggers couldn't be checked:", err instanceof Error ? err.message : err);
    }
  }

  private sync(): void {
    const wanted = new Set<string>();
    for (const r of this.d.routines.list()) {
      const box = r.email && !r.paused ? this.d.mail.store.byId(r.email.mailboxId) : undefined;
      if (box && this.ownsMailbox(r, box.ownerId)) wanted.add(box.id);
    }
    for (const [id, loop] of this.loops) {
      if (!wanted.has(id)) {
        loop.controller.abort();
        this.loops.delete(id);
      }
    }
    const now = this.now();
    for (const id of wanted) {
      if (this.loops.has(id)) continue;
      const failed = this.failedAt.get(id);
      if (failed !== undefined && now - failed < RETRY_AFTER_MS) continue;
      const controller = new AbortController();
      const done = this.loop(id, controller.signal).finally(() => {
        if (this.loops.get(id)?.controller === controller) this.loops.delete(id);
      });
      this.loops.set(id, { controller, done });
    }
  }

  private failed(mailboxId: string, err: unknown): void {
    this.failedAt.set(mailboxId, this.now());
    console.warn(`Mailbox ${mailboxId} couldn't be watched:`, err instanceof Error ? err.message : "error");
  }

  private async loop(mailboxId: string, signal: AbortSignal): Promise<void> {
    const mailbox = this.d.mail.store.byId(mailboxId);
    if (!mailbox) return;
    let source: MailSource;
    try {
      source = sourceFor(this.d.mail, mailbox);
    } catch (err) {
      return this.failed(mailboxId, err);
    }
    const startedAt = this.now();
    let since = this.d.log.cursor(mailboxId) ?? startedAt;
    try {
      // Catch up: everything since the last look. What came before this loop started was missed while closed.
      const found = new Map<string, MailSummary>();
      for (;;) {
        const page = await source.list(since, signal);
        for (const m of page) found.set(m.id, m);
        const newest = page.at(-1)?.date ?? since;
        if (page.length < LIST_LIMIT || newest <= since) break;
        since = newest;
      }
      const all = [...found.values()].sort((a, b) => a.date - b.date);
      await this.handle(
        mailbox,
        source,
        all.filter((m) => m.date < startedAt),
        true,
        signal,
      );
      await this.handle(
        mailbox,
        source,
        all.filter((m) => m.date >= startedAt),
        false,
        signal,
      );
      await watch(source, {
        since: Math.max(since, all.at(-1)?.date ?? since),
        signal,
        onMessage: (m) => this.handle(mailbox, source, [m], false, signal),
        onError: (err) =>
          console.warn(`Mailbox ${mailboxId} couldn't be read:`, err instanceof Error ? err.message : "error"),
        ...(this.d.sleep ? { sleep: this.d.sleep } : {}),
        ...(this.d.pollMs !== undefined ? { pollMs: this.d.pollMs } : {}),
      });
    } catch (err) {
      if (!signal.aborted) this.failed(mailboxId, err);
    } finally {
      await source.close?.().catch(() => undefined);
    }
  }

  /** Matches emails against the mailbox's routines and starts what's due. `late`: one run per routine, about the newest. */
  private async handle(
    mailbox: Mailbox,
    source: MailSource,
    mails: MailSummary[],
    late: boolean,
    signal: AbortSignal,
  ): Promise<void> {
    if (mails.length === 0) return;
    const fetched = new Map<string, MailMessage>();
    const routines = this.d.routines
      .list()
      .filter((r) => r.email?.mailboxId === mailbox.id && !r.paused && this.ownsMailbox(r, mailbox.ownerId));
    for (const r of routines) {
      const trigger = r.email;
      if (!trigger) continue;
      const matching = mails.filter(
        (m) =>
          m.date >= toSecond(r.emailSince ?? r.createdAt) &&
          matchesTrigger(trigger, m) &&
          !this.d.log.seen(r.id, m.messageId) &&
          !this.waiting.some((w) => w.routineId === r.id && w.mail.messageId === m.messageId),
      );
      const newest = matching.at(-1);
      if (!newest) continue;
      const groups = late
        ? [{ main: newest, others: matching.slice(0, -1) }]
        : matching.map((main) => ({ main, others: [] as MailSummary[] }));
      for (const { main, others } of groups) {
        if (signal.aborted) return;
        const at = this.now();
        const everyEmail = [main, ...others];
        if (this.d.log.firesSince(mailbox.id, at - HOUR) >= RUNS_PER_HOUR) {
          this.d.routines.markSkipped(r.id, {
            at,
            trigger: "email",
            skipped: "rate",
            email: { from: main.from, subject: main.subject },
          });
          for (const m of everyEmail) this.d.log.markSeen(r.id, m.messageId, at);
          continue;
        }
        let full = fetched.get(main.id);
        if (!full) {
          full = await source.fetch(main.id, signal);
          fetched.set(main.id, full);
        }
        this.begin({ routineId: r.id, mailboxId: mailbox.id, mail: full, others, since: at, late });
      }
    }
    // The cursor moves to the newest email dealt with, but not past one waiting for a busy bot.
    const waitingDates = this.waiting.filter((w) => w.mailboxId === mailbox.id).map((w) => w.mail.date);
    const newest = Math.max(...mails.map((m) => m.date));
    const to = waitingDates.length ? Math.min(newest, ...waitingDates) : newest;
    if (to > (this.d.log.cursor(mailbox.id) ?? 0)) this.d.log.setCursor(mailbox.id, to);
  }

  /** Starts the run, or keeps the email waiting while the bot is busy. */
  private begin(w: Waiting): void {
    const routine = this.d.routines.get(w.routineId);
    if (!routine?.email || routine.paused) {
      this.drop(w);
      return;
    }
    const at = this.now();
    const late = w.late || at - w.since > LATE_AFTER_MS;
    const dir = routine.email.saveAttachments && w.mail.attachments.length > 0 ? folderFor(w.mail) : undefined;
    const files = dir ? attachmentFiles(dir, w.mail) : undefined;
    let outcome: "started" | "busy";
    try {
      outcome = this.d.run(routine, {
        ...(late ? { late: true } : {}),
        email: { block: emailBlock(w.mail, w.others, dir), from: w.mail.from, subject: w.mail.subject },
        ...(files ? { files } : {}),
      });
    } catch (err) {
      // A run that can't start (its bot is gone, say) would fail the same way every time.
      console.error(`Routine ${routine.id} couldn't start from an email:`, err instanceof Error ? err.message : err);
      this.drop(w, true);
      return;
    }
    if (outcome === "busy") {
      if (!this.waiting.includes(w)) this.waiting.push(w);
      return;
    }
    for (const m of [w.mail, ...w.others]) this.d.log.markSeen(routine.id, m.messageId, at);
    this.d.log.addFire(w.mailboxId, at);
    this.drop(w);
  }

  private drop(w: Waiting, seen = false): void {
    this.waiting = this.waiting.filter((x) => x !== w);
    if (seen) for (const m of [w.mail, ...w.others]) this.d.log.markSeen(w.routineId, m.messageId, this.now());
  }

  private retryWaiting(): void {
    for (const w of [...this.waiting]) this.begin(w);
  }
}

/** Where an email's attachments go in the workspace: email/<arrival>-<short id>. */
function folderFor(mail: MailMessage): string {
  const d = new Date(mail.date);
  const p = (n: number) => String(n).padStart(2, "0");
  const stamp = `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}`;
  const id = createHash("sha256").update(mail.messageId).digest("hex").slice(0, 6);
  return `email/${stamp}-${id}`;
}

/** The attachments as files in `dir`, each name cut to a plain file name, none twice. */
export function attachmentFiles(dir: string, mail: MailMessage): RunFile[] {
  const used = new Set<string>();
  return mail.attachments.map((a, i) => {
    let name = a.name
      .replace(/^.*[\\/]/, "")
      .replace(/[^\w.\- ]+/g, "_")
      .replace(/^\.+/, "")
      .trim()
      .slice(0, 100);
    if (name === "") name = `attachment-${i + 1}`;
    while (used.has(name.toLowerCase())) name = `${i + 1}-${name}`;
    used.add(name.toLowerCase());
    return { path: `${dir}/${name}`, content: a.content };
  });
}
