// Streams one bridged run's reply into the chat (#320, FR-MSG-5): one message, edited as the answer grows at most
// once per edit interval, then a final edit split at the app's limit. Apps or chats that can't edit get the final
// reply only, and so does a chat whose edits start failing.
import type { MessageRef, OutMessage, TranscriptEntry } from "../types.ts";
import type { Replier } from "./manager.ts";
import { linkedFiles, splitText } from "./markup.ts";

/** The shortest gap between edits, whatever an app allows (FR-MSG-5: at most once per second). */
export const MIN_EDIT_MS = 1000;
/** The largest file a bridge moves either way (FR-MSG-4), unless the app's own limit is lower. */
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const WORKING = "_Working…_";
export const NO_REPLY = "(No reply.)";

/** A workspace file a reply links to, as found on this computer. */
export interface WorkspaceFile {
  path: string;
  size: number;
}

/** Time and timers for the pacing: the real ones by default, a manual clock in tests (#342). */
export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const realClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** Waits `ms` on the clock (never below 0), or rejects with the signal's reason as soon as it fires. */
function wait(clock: Clock, ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const stop = () => {
      clock.clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = clock.setTimeout(
      () => {
        signal.removeEventListener("abort", stop);
        resolve();
      },
      Math.max(0, ms),
    );
    signal.addEventListener("abort", stop, { once: true });
  });
}

export interface StreamOptions {
  /** Time and timers (tests pass a manual clock). */
  clock?: Clock;
  /** The floor under the app's edit interval (tests lower it). */
  minEditMs?: number;
  /** Looks up a file in the bot's workspace by its relative path; undefined when there's none. */
  workspaceFile?: (path: string) => Promise<WorkspaceFile | undefined>;
}

/** What a run has said so far: its text, whether a tool is running, and whether it has ended. Pure. */
export function replyText(entries: Iterable<TranscriptEntry>, runId: string): { text: string; working: boolean } {
  const mine = [...entries].filter((e) => e.runId === runId && !e.hidden).sort((a, b) => a.seq - b.seq);
  const parts: string[] = [];
  let working = false;
  for (const e of mine) {
    const b = e.body;
    if (b.kind === "assistant_text" && b.text.trim()) parts.push(b.text.trim());
    else if (b.kind === "error") parts.push(`Something went wrong: ${b.message}`);
    else if (b.kind === "status" && b.state === "running") working = true;
  }
  return { text: parts.join("\n\n"), working };
}

/** While streaming, a reply longer than one message shows its start; the final edit splits it properly. */
function clip(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, Math.max(0, limit - 1)).trimEnd()}…`;
}

export class ReplyStream {
  private readonly reply: Replier;
  private readonly interval: number;
  private readonly workspaceFile: StreamOptions["workspaceFile"];
  private readonly entries = new Map<string, TranscriptEntry>();
  private runId: string | undefined;
  private ref: MessageRef | undefined;
  private shown = "";
  private lastPost = 0;
  private readonly clock: Clock;
  private timer: unknown;
  private queue: Promise<void> = Promise.resolve();
  private finished = false;
  /** An edit failed (not a rate limit, which the queue retries): post the final reply on its own. */
  private editsFailed = false;
  /** Every listener of the run's entries, for #321's approval cards. */
  private readonly watchers: ((e: TranscriptEntry) => void)[] = [];

  constructor(reply: Replier, opts: StreamOptions = {}) {
    this.reply = reply;
    this.interval = Math.max(opts.minEditMs ?? MIN_EDIT_MS, reply.limits.editIntervalMs);
    this.workspaceFile = opts.workspaceFile;
    this.clock = opts.clock ?? realClock;
  }

  /** Hears every entry of the run as it's written or changed. */
  watch(listener: (e: TranscriptEntry) => void): void {
    this.watchers.push(listener);
  }

  /** Every entry of the bot's transcript; those of other runs are ignored once the run is known. */
  take(entry: TranscriptEntry): void {
    if (this.runId !== undefined && entry.runId !== this.runId) return;
    this.entries.set(entry.id, entry);
    if (this.runId === undefined) return;
    for (const w of this.watchers) w(entry);
    this.schedule();
  }

  /** The run has started: entries heard before it are filtered to it. */
  start(runId: string): void {
    this.runId = runId;
    for (const [id, e] of this.entries) {
      if (e.runId !== runId) this.entries.delete(id);
      else for (const w of this.watchers) w(e);
    }
    this.schedule();
  }

  /** The run has ended: the last edit, the rest of a long reply, and the files it links to. */
  async finish(): Promise<void> {
    if (this.finished) return;
    this.finished = true;
    if (this.timer !== undefined) this.clock.clearTimeout(this.timer);
    this.timer = undefined;
    await this.queue;
    if (this.reply.signal.aborted || this.runId === undefined) return;
    const { text } = replyText(this.entries.values(), this.runId);
    const { files, notes } = await this.files(text);
    const full = [text || (files.length ? "" : NO_REPLY), ...notes].filter(Boolean).join("\n\n");
    const pieces = full ? splitText(full, this.reply.limits.textLength) : [];
    let rest = pieces;
    if (this.ref && !this.editsFailed && pieces[0] !== undefined) {
      try {
        // The final edit keeps the pace too; when the last edit is older than the interval there's no wait (#342).
        await wait(this.clock, this.lastPost + this.interval - this.clock.now(), this.reply.signal);
        if (pieces[0] !== this.shown) await this.reply.edit(this.ref, { text: pieces[0] });
        rest = pieces.slice(1);
      } catch (err) {
        if (this.reply.signal.aborted) return;
        console.warn("A bridged reply couldn't be edited; posting it again:", err instanceof Error ? err.message : err);
      }
    }
    if (rest.length === 0 && files.length) rest = [files.map((f) => f.name).join(", ")];
    for (const [i, piece] of rest.entries()) {
      const last = i === rest.length - 1;
      const m: OutMessage = { text: piece, ...(last && files.length ? { files } : {}) };
      await this.reply.send(m);
    }
  }

  private schedule(): void {
    if (this.finished || this.timer !== undefined || !this.reply.limits.canEdit || this.editsFailed) return;
    const delay = Math.max(0, this.lastPost + this.interval - this.clock.now());
    this.timer = this.clock.setTimeout(() => {
      this.timer = undefined;
      this.queue = this.queue.then(() => this.flush());
    }, delay);
  }

  private async flush(): Promise<void> {
    if (this.finished || this.runId === undefined || this.reply.signal.aborted) return;
    const { text, working } = replyText(this.entries.values(), this.runId);
    const body = clip([text, working ? WORKING : ""].filter(Boolean).join("\n\n"), this.reply.limits.textLength);
    if (!body || body === this.shown) return;
    try {
      if (this.ref) await this.reply.edit(this.ref, { text: body });
      else this.ref = await this.reply.send({ text: body });
      this.shown = body;
    } catch (err) {
      // A chat that refuses edits gets the final reply only (FR-MSG-5).
      console.warn("A bridged reply stopped streaming:", err instanceof Error ? err.message : err);
      this.editsFailed = true;
    } finally {
      this.lastPost = this.clock.now();
    }
  }

  /** The workspace files the reply links to that the app can take, and a note for each it can't. */
  private async files(text: string): Promise<{ files: { name: string; path: string }[]; notes: string[] }> {
    const files: { name: string; path: string }[] = [];
    const notes: string[] = [];
    if (!this.workspaceFile) return { files, notes };
    const max = Math.min(MAX_FILE_BYTES, this.reply.limits.fileBytes);
    for (const rel of linkedFiles(text)) {
      let found: WorkspaceFile | undefined;
      try {
        found = await this.workspaceFile(rel);
      } catch (err) {
        console.warn(`Couldn't look up ${rel} for a bridged reply:`, err instanceof Error ? err.message : err);
      }
      if (!found) continue;
      const name = rel.split("/").pop() ?? rel;
      if (found.size > max) notes.push(`(${name} is too big to send here.)`);
      else files.push({ name, path: found.path });
    }
    return { files, notes };
  }
}
