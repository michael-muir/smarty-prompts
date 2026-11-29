// The gateway's side of the local executor (#30): requests for the user's own computer wait here until its helper
// polls for them, and the helper's frames settle them. Only http.ts knows these arrive over HTTP.
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, realpath, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { truncateMiddle } from "../agent/shell.ts";
import type { LocalFrame, LocalHello, LocalRequest, LocalResult, LocalStatus, NewLocalRequest } from "../types.ts";

export const NOT_CONNECTED = "Your computer isn't connected. Open SmartyPrompts on it to let bots use it.";
export const WENT_OFFLINE = "Your computer went offline.";
/** Files either way: at most this many bytes. */
export const MAX_FILE_BYTES = 100 * 1024 * 1024;
/** Characters of a command's output kept; the middle goes when there's more. */
export const MAX_OUTPUT = 200_000;
export const DEFAULT_EXEC_MS = 2 * 60_000;
export const MAX_EXEC_MS = 30 * 60_000;
/** How long the gateway waits past a request's own time for the helper to answer. */
const ANSWER_MARGIN_MS = 30_000;
/** Moving a file or running a tool has no time of its own. */
const OTHER_MS = 10 * 60_000;

interface Session {
  id: string;
  hello: LocalHello;
  lastPoll: number;
  /** Requests sent but not yet acked: sent again on the next poll. */
  queue: LocalRequest[];
  /** A poll waiting for work. */
  wake?: () => void;
}

interface Pending {
  request: LocalRequest;
  session: string;
  output: string;
  onOutput?: (text: string) => void;
  settle(result: LocalResult): void;
  /** For an upload, where it lands; for a download, the file served. Each is used once. */
  file?: { kind: "upload" | "download"; path: string; used: boolean };
}

export class FileRefused extends Error {}

export class LocalExecutor {
  private readonly workspaceOf: (botId: string) => Promise<string>;
  private readonly now: () => number;
  private readonly offlineAfterMs: number;
  private readonly pollWaitMs: number;
  private session: Session | undefined;
  private readonly pending = new Map<string, Pending>();
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(opts: {
    workspaceOf(botId: string): Promise<string>;
    now?: () => number;
    offlineAfterMs?: number;
    pollWaitMs?: number;
  }) {
    this.workspaceOf = opts.workspaceOf;
    this.now = opts.now ?? Date.now;
    this.offlineAfterMs = opts.offlineAfterMs ?? 45_000;
    this.pollWaitMs = opts.pollWaitMs ?? 25_000;
  }

  /** Checks for a helper gone quiet every few seconds. */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.sweep(), 5_000);
    this.timer.unref();
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    if (this.session) this.drop(this.session, WENT_OFFLINE);
  }

  status(): LocalStatus {
    const s = this.online();
    if (!s) return { online: false };
    const { name, platform, shell } = s.hello;
    return { online: true, machine: { name, platform, shell } };
  }

  /** The helper connects: a new session, replacing any other (one computer at a time). */
  hello(hello: LocalHello): string {
    if (this.session) this.drop(this.session, WENT_OFFLINE);
    const id = randomUUID();
    this.session = { id, hello, lastPoll: this.now(), queue: [] };
    return id;
  }

  bye(sessionId: string): void {
    if (this.session?.id === sessionId) this.drop(this.session, WENT_OFFLINE);
  }

  /**
   * The helper asks for work, acking what it took. Waits until there's some, `pollWaitMs` passes, or `signal` fires
   * (the helper hung up). "gone" when the session isn't the current one.
   */
  async poll(sessionId: string, ack: readonly string[], signal?: AbortSignal): Promise<LocalRequest[] | "gone"> {
    const s = this.session;
    if (!s || s.id !== sessionId) return "gone";
    s.lastPoll = this.now();
    if (ack.length) s.queue = s.queue.filter((r) => !ack.includes(r.id));
    if (!s.queue.length) {
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", done);
          if (s.wake === done) s.wake = undefined;
          resolve();
        };
        const timer = setTimeout(done, this.pollWaitMs);
        signal?.addEventListener("abort", done, { once: true });
        s.wake?.();
        s.wake = done;
      });
      s.lastPoll = this.now();
    }
    if (this.session !== s) return "gone";
    return [...s.queue];
  }

  /** The helper's news about its requests. "gone" when the session isn't the current one. */
  respond(sessionId: string, frames: readonly LocalFrame[]): "gone" | undefined {
    if (this.session?.id !== sessionId) return "gone";
    for (const frame of frames) {
      const p = this.pending.get(frame.requestId);
      if (!p || p.session !== sessionId) continue;
      switch (frame.type) {
        case "output": {
          p.output =
            p.output.length + frame.text.length > MAX_OUTPUT * 2
              ? truncateMiddle(p.output + frame.text, MAX_OUTPUT)
              : p.output + frame.text;
          p.onOutput?.(frame.text);
          break;
        }
        case "done":
          p.settle({
            ok: true,
            ...(frame.exitCode !== undefined ? { exitCode: frame.exitCode } : {}),
            ...(p.request.kind === "exec" ? { output: truncateMiddle(p.output, MAX_OUTPUT) } : {}),
            ...(frame.bytes !== undefined ? { bytes: frame.bytes } : {}),
            ...(frame.result !== undefined ? { result: frame.result } : {}),
          });
          break;
        case "error":
          p.settle({ ok: false, message: frame.message });
          break;
        case "refused":
          p.settle({ ok: false, refused: true, message: frame.reason });
          break;
      }
    }
    return undefined;
  }

  /** Writes an upload's bytes into the bot's workspace. Once per request, from its session; returns the size. */
  async receiveUpload(sessionId: string, requestId: string, body: Readable): Promise<number> {
    const target = this.fileOf(sessionId, requestId, "upload");
    const tmp = `${target}.${randomUUID()}.part`;
    let bytes = 0;
    try {
      await pipeline(
        body,
        async function* (source: AsyncIterable<Buffer>) {
          for await (const chunk of source) {
            bytes += chunk.length;
            if (bytes > MAX_FILE_BYTES) throw new FileRefused("The file is larger than 100 MB.");
            yield chunk;
          }
        },
        createWriteStream(tmp),
      );
      await rename(tmp, target);
      return bytes;
    } catch (err) {
      await rm(tmp, { force: true });
      throw err;
    }
  }

  /** The workspace file a download serves, once, to its session. */
  sendDownload(sessionId: string, requestId: string): Readable {
    return createReadStream(this.fileOf(sessionId, requestId, "download"));
  }

  /** Acts on the user's computer through the helper. Aborting stops it there too. */
  async run(
    request: NewLocalRequest,
    opts: { signal: AbortSignal; onOutput?: (text: string) => void },
  ): Promise<LocalResult> {
    if (opts.signal.aborted) return { ok: false, message: "Stopped." };
    const s = this.online();
    if (!s) return { ok: false, message: NOT_CONNECTED };
    const id = randomUUID();

    let full: LocalRequest;
    let file: Pending["file"];
    try {
      if (request.kind === "download") {
        const path = await this.inWorkspace(request.botId, request.from, "existing");
        const info = await stat(path);
        if (!info.isFile()) return { ok: false, message: `${request.from} isn't a file in the bot's workspace.` };
        if (info.size > MAX_FILE_BYTES) return { ok: false, message: "The file is larger than 100 MB." };
        full = { ...request, id, sha256: await sha256Of(path), bytes: info.size };
        file = { kind: "download", path, used: false };
      } else if (request.kind === "upload") {
        const path = await this.inWorkspace(request.botId, request.to, "new");
        full = { ...request, id };
        file = { kind: "upload", path, used: false };
      } else if (request.kind === "exec") {
        const timeoutMs = Math.min(Math.max(1, request.timeoutMs ?? DEFAULT_EXEC_MS), MAX_EXEC_MS);
        full = { ...request, id, timeoutMs };
      } else {
        full = { ...request, id };
      }
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
    // The session may have changed while the file was read.
    if (this.session !== s) return { ok: false, message: WENT_OFFLINE };

    const waitMs = (full.kind === "exec" ? (full.timeoutMs ?? DEFAULT_EXEC_MS) : OTHER_MS) + ANSWER_MARGIN_MS;
    return new Promise<LocalResult>((resolve) => {
      const settle = (result: LocalResult) => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        clearTimeout(timer);
        opts.signal.removeEventListener("abort", onAbort);
        s.queue = s.queue.filter((r) => r.id !== id);
        resolve(result);
      };
      // The helper may already be running it: tell it to stop.
      const stopThere = () => {
        if (this.session !== s || !this.pending.has(id)) return;
        s.queue.push({ id: randomUUID(), kind: "cancel", target: id });
        s.wake?.();
      };
      const onAbort = () => {
        stopThere();
        settle({ ok: false, message: "Stopped." });
      };
      const timer = setTimeout(() => {
        stopThere();
        settle({ ok: false, message: "Your computer didn't answer in time." });
      }, waitMs);
      this.pending.set(id, {
        request: full,
        session: s.id,
        output: "",
        ...(opts.onOutput ? { onOutput: opts.onOutput } : {}),
        settle,
        ...(file ? { file } : {}),
      });
      opts.signal.addEventListener("abort", onAbort, { once: true });
      s.queue.push(full);
      s.wake?.();
    });
  }

  /** Takes a helper offline when it's stopped polling. */
  sweep(): void {
    const s = this.session;
    if (s && !s.wake && this.now() - s.lastPoll >= this.offlineAfterMs) this.drop(s, WENT_OFFLINE);
  }

  private online(): Session | undefined {
    this.sweep();
    return this.session;
  }

  private drop(s: Session, message: string): void {
    if (this.session === s) this.session = undefined;
    s.wake?.();
    for (const p of [...this.pending.values()]) if (p.session === s.id) p.settle({ ok: false, message });
  }

  private fileOf(sessionId: string, requestId: string, kind: "upload" | "download"): string {
    const p = this.pending.get(requestId);
    if (!p || p.session !== sessionId || p.file?.kind !== kind || p.file.used) {
      throw new FileRefused("No such transfer.");
    }
    p.file.used = true;
    return p.file.path;
  }

  /**
   * A path in the bot's workspace, checked to stay inside it after following links: a bot can make a link to anywhere
   * on the host, and the gateway mustn't follow one out. "new" may not exist yet; its folder is made.
   */
  private async inWorkspace(botId: string, rel: string, mode: "existing" | "new"): Promise<string> {
    const root = await realpath(await this.workspaceOf(botId));
    const outside = () => new Error(`${rel} isn't in the bot's workspace.`);
    if (!rel || isAbsolute(rel)) throw outside();
    const wanted = resolve(root, rel);
    if (!within(root, wanted) || wanted === root) throw outside();
    if (mode === "existing") {
      const real = await realpath(wanted).catch(() => {
        throw new Error(`${rel} isn't in the bot's workspace.`);
      });
      if (!within(root, real)) throw outside();
      return real;
    }
    // Check the nearest folder that exists before making any: a link on the way could lead out.
    let existing = dirname(wanted);
    for (;;) {
      const real = await realpath(existing).catch(() => undefined);
      if (real !== undefined) {
        if (!within(root, real)) throw outside();
        break;
      }
      existing = dirname(existing);
    }
    await mkdir(dirname(wanted), { recursive: true });
    const folder = await realpath(dirname(wanted));
    if (!within(root, folder)) throw outside();
    return join(folder, basename(wanted));
  }
}

function within(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

async function sha256Of(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}
