// The local executor's helper (#30): runs on the user's computer while the app supervises it, pulls requests from
// the gateway, refuses any without an approval or grant, runs the rest and reports back, and audits each one.
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { homedir, hostname, platform } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { defaultShell, runShell, type ShellInfo } from "../agent/shell.ts";
import type { LocalAction, LocalAuthorization, LocalFrame, LocalHello, LocalRequest } from "../types.ts";
import { type AuditLine, AuditLog } from "./audit.ts";
import { DEFAULT_EXEC_MS, MAX_EXEC_MS, MAX_FILE_BYTES, MAX_OUTPUT } from "./executor.ts";
import { decide, GrantStore } from "./grants.ts";
import { isLocalAction } from "./rules.ts";

/** How often streamed output is sent. */
const OUTPUT_EVERY_MS = 250;
/** Entries a list returns at most. */
const MAX_ENTRIES = 1000;
/** How long stopping waits for requests to finish their audit lines and results. */
const STOP_WAIT_MS = 5_000;
/** How many request ids are remembered, so one sent twice runs once. */
const REMEMBERED = 1000;
/** The gateway answers a poll within 25 s. */
const POLL_TIMEOUT_MS = 60_000;
/** Output streamed as it comes; past it, only the latest part is kept, for the end. */
// Head, marker and tail together stay under the gateway's cap, so it never cuts them a second time.
const HEAD = (MAX_OUTPUT - 200) / 2;

/** A frame without its request id: what a request's handler reports. */
type FrameBody = LocalFrame extends infer F ? (F extends { requestId: string } ? Omit<F, "requestId"> : never) : never;

export type Opener = (target: string) => Promise<void>;

export interface HelperOptions {
  gatewayUrl: string;
  token?: string;
  /** Where the machine id and the audit log are kept. */
  dataDir: string;
  fetch?: typeof fetch;
  shell?: ShellInfo;
  /** Opens a file, folder or URL with its default app; one per OS by default. */
  opener?: Opener;
  /** Where relative paths start: the home folder by default. */
  home?: string;
  log?: (line: string) => void;
  /** The longest wait between retries when the gateway can't be reached. */
  retryMaxMs?: number;
  /** The clock approvals age by. */
  now?: () => number;
}

/** An authorization in the shape #31 will check. Anything else is refused. */
export function isAuthorization(v: unknown): v is LocalAuthorization {
  if (!v || typeof v !== "object") return false;
  const keys = Object.keys(v);
  const value = (v as Record<string, unknown>)[keys[0] ?? ""];
  return (
    keys.length === 1 && (keys[0] === "approval" || keys[0] === "grant") && typeof value === "string" && value !== ""
  );
}

/** An approval the app passed on: good once, for this bot and exactly this action, for a while. */
export interface ApprovalNote {
  approval: string;
  botId: string;
  action: LocalAction;
}

/** How long an approval stays good. */
const APPROVAL_TTL_MS = 10 * 60_000;
/** A request can arrive just before the app's word of its approval: wait this long for it. */
const APPROVAL_WAIT_MS = 2_000;

/** The parts of an action that say what it does, for comparing a request with what the user approved. */
export function sameAction(a: LocalAction, b: LocalAction): boolean {
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case "exec":
      return b.kind === "exec" && a.command === b.command && (a.cwd ?? "") === (b.cwd ?? "");
    case "upload":
      return b.kind === "upload" && a.path === b.path && a.to === b.to;
    case "download":
      return b.kind === "download" && a.from === b.from && a.path === b.path;
    case "tool":
      return b.kind === "tool" && a.name === b.name && a.input.path === b.input.path;
  }
}

/** A request's action, without what the gateway adds. */
function actionOf(request: Exclude<LocalRequest, { kind: "cancel" | "check" }>): LocalAction {
  switch (request.kind) {
    case "exec":
      return { kind: "exec", command: request.command, ...(request.cwd !== undefined ? { cwd: request.cwd } : {}) };
    case "upload":
      return { kind: "upload", path: request.path, to: request.to };
    case "download":
      return { kind: "download", from: request.from, path: request.path };
    case "tool":
      return { kind: "tool", name: request.name, input: { path: request.input.path } };
  }
}

export class LocalHelper {
  private readonly opts: HelperOptions;
  private readonly grants: GrantStore;
  private readonly now: () => number;
  private readonly approvals = new Map<string, ApprovalNote & { at: number }>();
  private readonly approvalWaiters = new Set<() => void>();
  private readonly fetchFn: typeof fetch;
  private readonly shell: ShellInfo;
  private readonly opener: Opener;
  private readonly home: string;
  private readonly log: (line: string) => void;
  private readonly audit: AuditLog;
  private readonly hello: LocalHello;
  private readonly stopping = new AbortController();
  private readonly running = new Map<string, AbortController>();
  private readonly taken = new Set<string>();
  /** Requests being handled, so stopping can let them finish their audit lines and results. */
  private readonly handling = new Set<Promise<void>>();
  private session: string | undefined;
  private loop: Promise<void> | undefined;

  constructor(opts: HelperOptions) {
    this.opts = opts;
    this.fetchFn = opts.fetch ?? fetch;
    this.shell = opts.shell ?? defaultShell();
    this.opener = opts.opener ?? openWithDefaultApp;
    this.home = opts.home ?? homedir();
    this.log = opts.log ?? ((line) => console.log(line));
    this.audit = new AuditLog(opts.dataDir);
    this.grants = new GrantStore(opts.dataDir);
    this.now = opts.now ?? Date.now;
    this.hello = {
      machineId: machineId(opts.dataDir),
      name: hostname(),
      platform: platform(),
      shell: this.shell.name,
      localRoot: this.home,
      capabilities: ["exec", "upload", "download", "tool:list", "tool:open"],
    };
  }

  start(): void {
    this.loop ??= this.pull();
  }

  /** The app's word that the user approved an action on a card. */
  approve(note: ApprovalNote): void {
    const now = this.now();
    for (const [id, a] of this.approvals) if (now - a.at > APPROVAL_TTL_MS) this.approvals.delete(id);
    this.approvals.set(note.approval, { ...note, at: now });
    for (const wake of this.approvalWaiters) wake();
  }

  /** Why a request may not run, or undefined when its approval or grant covers it. Uses up an approval. */
  private async refusal(request: Exclude<LocalRequest, { kind: "cancel" | "check" }>): Promise<string | undefined> {
    const none = "No approval or standing grant allowed this.";
    const by = request.authorizedBy;
    if (!isAuthorization(by)) return none;
    const action = actionOf(request);
    const place = { home: this.home, platform: platform() };
    const check = decide(this.grants.read(), request.botId, action, place);
    if (check.decision === "refused") {
      return check.why === "off"
        ? "Running things on this computer is turned off."
        : "You've set this not to be allowed.";
    }
    if ("grant" in by) return check.decision === "allow" && check.rule === by.grant ? undefined : none;
    const note = await this.approvalFor(by.approval, this.stopping.signal);
    if (!note) return "This computer didn't hear of that approval. Allow it in the SmartyPrompts app on this computer.";
    if (this.now() - note.at > APPROVAL_TTL_MS) return "That approval is too old. Ask again.";
    if (note.botId !== request.botId || !sameAction(note.action, action)) return none;
    this.approvals.delete(by.approval); // good once
    return undefined;
  }

  private async approvalFor(id: string, signal: AbortSignal): Promise<(ApprovalNote & { at: number }) | undefined> {
    const found = this.approvals.get(id);
    if (found || signal.aborted) return found;
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        this.approvalWaiters.delete(check);
        resolve(this.approvals.get(id));
      };
      const check = () => {
        if (this.approvals.has(id)) done();
      };
      const timer = setTimeout(done, APPROVAL_WAIT_MS);
      signal.addEventListener("abort", done, { once: true });
      this.approvalWaiters.add(check);
    });
  }

  /** Stops pulling, stops what's running, and says bye. */
  async stop(): Promise<void> {
    if (this.stopping.signal.aborted) return;
    this.stopping.abort();
    for (const c of this.running.values()) c.abort();
    await this.loop;
    // Each stopped request still writes its end line and tells the gateway, within a few seconds.
    await Promise.race([Promise.allSettled([...this.handling]), sleep(STOP_WAIT_MS)]);
    if (this.session) {
      await this.post("/local/bye", { session: this.session }, AbortSignal.timeout(3000)).catch((err: unknown) =>
        this.log(`[local] couldn't say bye: ${message(err)}`),
      );
      this.session = undefined;
    }
  }

  private async pull(): Promise<void> {
    let ack: string[] = [];
    let wait = 1000;
    while (!this.stopping.signal.aborted) {
      try {
        if (!this.session) {
          const said = await this.post("/local/hello", this.hello, this.stopping.signal);
          const session = (said as { session?: unknown }).session;
          if (typeof session !== "string") throw new Error("The gateway didn't give a session.");
          this.session = session;
          ack = [];
          this.log(`[local] connected to ${this.opts.gatewayUrl}`);
        }
        // Past the gateway's own wait, a poll that hasn't answered is a dead connection.
        const signal = AbortSignal.any([this.stopping.signal, AbortSignal.timeout(POLL_TIMEOUT_MS)]);
        const got = await this.post("/local/poll", { session: this.session, ack }, signal);
        if (got === "gone") {
          // Replaced, or another computer holds the gateway: wait before trying again, so two never take turns fast.
          this.session = undefined;
          this.log(`[local] the gateway dropped this session; saying hello again in ${wait / 1000} s`);
          await sleep(wait, this.stopping.signal);
          wait = Math.min(wait * 2, this.opts.retryMaxMs ?? 30_000);
          continue;
        }
        const requests = (got as { requests?: LocalRequest[] }).requests ?? [];
        ack = [];
        for (const request of requests) {
          ack.push(request.id);
          if (this.taken.has(request.id)) continue;
          this.remember(request.id);
          const handled = this.handle(request, this.session).catch((err: unknown) =>
            this.log(`[local] request ${request.id} failed: ${message(err)}`),
          );
          this.handling.add(handled);
          void handled.finally(() => this.handling.delete(handled));
        }
        wait = 1000;
      } catch (err) {
        if (this.stopping.signal.aborted) break;
        this.log(`[local] can't reach the gateway (${message(err)}); trying again in ${wait / 1000} s`);
        await sleep(wait, this.stopping.signal);
        wait = Math.min(wait * 2, this.opts.retryMaxMs ?? 30_000);
      }
    }
  }

  private remember(id: string): void {
    this.taken.add(id);
    if (this.taken.size > REMEMBERED) {
      const oldest = this.taken.values().next().value;
      if (oldest !== undefined) this.taken.delete(oldest);
    }
  }

  private async handle(request: LocalRequest, session: string): Promise<void> {
    if (request.kind === "cancel") {
      this.running.get(request.target)?.abort();
      return;
    }
    const out = new Frames(request.id, (frames) => this.respond(session, frames));
    if (request.kind === "check") {
      if (!isLocalAction(request.action)) return out.finish({ type: "error", message: "That isn't an action." });
      const place = { home: this.home, platform: platform() };
      return out.finish({ type: "done", result: decide(this.grants.read(), request.botId, request.action, place) });
    }
    const base = { id: request.id, botId: request.botId, kind: request.kind };
    const began = Date.now();
    const end = (line: Omit<Extract<AuditLine, { event: "end" }>, "event" | "id" | "botId" | "kind" | "ms">) =>
      this.audit.write({ event: "end", ...base, ...line, ms: Date.now() - began });

    const reason = await this.refusal(request);
    if (reason) {
      end({ outcome: "refused", message: reason });
      return out.finish({ type: "refused", reason });
    }
    const { id: _id, botId: _bot, authorizedBy, ...detail } = request;
    if (!this.audit.write({ event: "start", ...base, detail, authorizedBy })) {
      const reason = "The helper couldn't write its audit log, so it didn't run this.";
      return out.finish({ type: "refused", reason });
    }

    const control = new AbortController();
    this.running.set(request.id, control);
    try {
      const frame = await this.act(request, session, control.signal, out);
      if (control.signal.aborted) {
        end({ outcome: "cancelled" });
        return out.finish({ type: "error", message: "Stopped." });
      }
      end({
        outcome: "done",
        ...(frame.exitCode !== undefined ? { exitCode: frame.exitCode } : {}),
        ...(frame.bytes !== undefined ? { bytes: frame.bytes } : {}),
        ...(request.kind === "exec" ? { outputChars: out.sent } : {}),
      });
      await out.finish({ type: "done", ...frame });
    } catch (err) {
      const msg = message(err);
      end({ outcome: control.signal.aborted ? "cancelled" : "error", message: msg });
      await out.finish({ type: "error", message: msg });
    } finally {
      this.running.delete(request.id);
    }
  }

  /** Does the request; throws with a message for the user when it can't. */
  private async act(
    request: Exclude<LocalRequest, { kind: "cancel" }>,
    session: string,
    signal: AbortSignal,
    out: Frames,
  ): Promise<{ exitCode?: number | null; bytes?: number; result?: unknown }> {
    switch (request.kind) {
      case "exec": {
        const timeoutMs = Math.min(Math.max(1, request.timeoutMs ?? DEFAULT_EXEC_MS), MAX_EXEC_MS);
        const r = await runShell(
          request.command,
          {
            cwd: this.local(request.cwd ?? "."),
            signal,
            timeoutMs,
            maxOutput: MAX_OUTPUT,
            onOutput: (chunk) => out.output(chunk),
          },
          this.shell,
        );
        if (r.timedOut) throw new Error(`The command ran out of time (${Math.round(timeoutMs / 1000)} s).`);
        return { exitCode: r.exitCode };
      }
      case "upload": {
        const path = this.local(request.path);
        const info = await stat(path).catch(() => undefined);
        if (!info?.isFile()) throw new Error(`${request.path} isn't a file on this computer.`);
        if (info.size > MAX_FILE_BYTES) throw new Error("The file is larger than 100 MB.");
        const res = await this.fetchFn(this.fileUrl(request.id, session), {
          method: "PUT",
          headers: this.headers("application/octet-stream"),
          body: Readable.toWeb(createReadStream(path)) as ReadableStream,
          duplex: "half",
          signal,
        } as RequestInit);
        if (!res.ok) throw new Error(await problem(res));
        return { bytes: info.size };
      }
      case "download": {
        const path = this.local(request.path);
        const res = await this.fetchFn(this.fileUrl(request.id, session), { headers: this.headers(), signal });
        if (!res.ok || !res.body) throw new Error(await problem(res));
        await mkdir(dirname(path), { recursive: true });
        const tmp = join(dirname(path), `.${basename(path)}.${randomUUID()}.part`);
        const hash = createHash("sha256");
        let bytes = 0;
        try {
          await pipeline(
            Readable.fromWeb(res.body as import("node:stream/web").ReadableStream),
            async function* (source: AsyncIterable<Buffer>) {
              for await (const chunk of source) {
                bytes += chunk.length;
                if (bytes > request.bytes) throw new Error("The file was larger than expected.");
                hash.update(chunk);
                yield chunk;
              }
            },
            createWriteStream(tmp),
            { signal },
          );
          if (bytes !== request.bytes || hash.digest("hex") !== request.sha256) {
            throw new Error("The file arrived damaged; nothing was saved.");
          }
          await rename(tmp, path);
        } catch (err) {
          await rm(tmp, { force: true });
          throw err;
        }
        return { bytes };
      }
      case "tool": {
        if (request.name === "list") return { result: await this.list(this.local(request.input.path)) };
        const target = request.input.path;
        if (/^https?:\/\//i.test(target)) await this.opener(target);
        else {
          const path = this.local(target);
          if (!existsSync(path)) throw new Error(`${target} doesn't exist on this computer.`);
          await this.opener(path);
        }
        return {};
      }
      default:
        throw new Error("The helper doesn't know this request.");
    }
  }

  private async list(path: string) {
    const entries = await readdir(path, { withFileTypes: true }).catch(() => {
      throw new Error(`${path} isn't a folder on this computer.`);
    });
    const shown = entries.slice(0, MAX_ENTRIES);
    const listed = await Promise.all(
      shown.map(async (e) => {
        const info = await stat(join(path, e.name)).catch(() => undefined);
        return {
          name: e.name,
          type: e.isDirectory() ? "folder" : e.isFile() ? "file" : e.isSymbolicLink() ? "link" : "other",
          ...(info?.isFile() ? { size: info.size } : {}),
          ...(info ? { modified: info.mtime.toISOString() } : {}),
        };
      }),
    );
    return { path, entries: listed, truncated: entries.length > shown.length };
  }

  /** A path on this computer: absolute as given, else from the home folder; "~" is the home folder too. */
  private local(path: string): string {
    const p = path === "~" ? this.home : /^~[\\/]/.test(path) ? join(this.home, path.slice(2)) : path;
    return isAbsolute(p) ? p : resolve(this.home, p);
  }

  private async respond(session: string, frames: LocalFrame[]): Promise<void> {
    // A few tries: a lost result would leave the bot waiting until the gateway gives up.
    for (let attempt = 1; ; attempt++) {
      try {
        const r = await this.post("/local/respond", { session, frames }, AbortSignal.timeout(15_000));
        if (r === "gone") this.log("[local] the gateway forgot this session; a result was dropped");
        return;
      } catch (err) {
        if (attempt >= 3) {
          this.log(`[local] couldn't send a result: ${message(err)}`);
          return;
        }
        await sleep(500 * attempt);
      }
    }
  }

  private headers(contentType?: string): Record<string, string> {
    return {
      ...(contentType ? { "content-type": contentType } : {}),
      ...(this.opts.token ? { authorization: `Bearer ${this.opts.token}` } : {}),
    };
  }

  private fileUrl(requestId: string, session: string): string {
    return `${this.base()}/local/files/${encodeURIComponent(requestId)}?session=${encodeURIComponent(session)}`;
  }

  private base(): string {
    return this.opts.gatewayUrl.replace(/\/+$/, "");
  }

  /** A JSON call; "gone" when the gateway doesn't know the session (409). */
  private async post(path: string, body: unknown, signal: AbortSignal): Promise<unknown> {
    const res = await this.fetchFn(`${this.base()}${path}`, {
      method: "POST",
      headers: this.headers("application/json"),
      body: JSON.stringify(body),
      signal,
    });
    if (res.status === 409) return "gone";
    if (!res.ok) throw new Error(await problem(res));
    return res.status === 204 ? {} : res.json();
  }
}

/** One request's frames: output batched every 250 ms and capped, then the last frame. */
class Frames {
  /** Characters of output the command wrote. */
  sent = 0;
  private buffer = "";
  /** Past the cap, the latest output, for the end. */
  private tail = "";
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly requestId: string;
  private readonly send: (frames: LocalFrame[]) => Promise<void>;
  private chain: Promise<void> = Promise.resolve();

  constructor(requestId: string, send: (frames: LocalFrame[]) => Promise<void>) {
    this.requestId = requestId;
    this.send = send;
  }

  output(text: string): void {
    const room = Math.max(0, HEAD - this.sent);
    this.sent += text.length;
    this.buffer += text.slice(0, room);
    if (text.length > room) this.tail = (this.tail + text.slice(room)).slice(-HEAD);
    this.timer ??= setTimeout(() => this.flush(), OUTPUT_EVERY_MS);
  }

  /** Sends what's left and the last frame; settles once they're sent. */
  finish(last: FrameBody): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    const frames: LocalFrame[] = [];
    const omitted = this.sent - Math.min(this.sent, HEAD) - this.tail.length;
    if (omitted > 0) this.buffer += `\n\n[… ${omitted} characters omitted …]\n\n`;
    this.buffer += this.tail;
    if (this.buffer) frames.push({ requestId: this.requestId, type: "output", text: this.buffer });
    this.buffer = "";
    this.tail = "";
    frames.push({ requestId: this.requestId, ...last } as LocalFrame);
    this.queue(frames);
    return this.chain;
  }

  private flush(): void {
    this.timer = undefined;
    if (!this.buffer) return;
    this.queue([{ requestId: this.requestId, type: "output", text: this.buffer }]);
    this.buffer = "";
  }

  /** Frames go one batch at a time, so output arrives in order and before the end. */
  private queue(frames: LocalFrame[]): void {
    this.chain = this.chain.then(() => this.send(frames));
  }
}

/** The machine's id: made once and kept, so the gateway knows a helper coming back. */
function machineId(dataDir: string): string {
  const file = join(dataDir, "machine-id");
  try {
    const kept = readFileSync(file, "utf8").trim();
    if (kept) return kept;
  } catch {
    // none yet
  }
  const id = randomUUID();
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(file, id);
  return id;
}

/** The OS's own opener, started without a shell so the target can't be read as a command. */
export function openerFor(os: NodeJS.Platform): { command: string; args: (target: string) => string[] } {
  if (os === "win32") return { command: "explorer.exe", args: (t) => [t] };
  if (os === "darwin") return { command: "open", args: (t) => [t] };
  return { command: "xdg-open", args: (t) => [t] };
}

const openWithDefaultApp: Opener = (target) =>
  new Promise((resolve, reject) => {
    const { command, args } = openerFor(platform());
    const child = spawn(command, args(target), { detached: true, stdio: "ignore", windowsHide: false });
    child.once("error", (err) => reject(new Error(`Couldn't open ${target}: ${err.message}`)));
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });

async function problem(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  try {
    const error = (JSON.parse(text) as { error?: unknown }).error;
    if (typeof error === "string") return error;
  } catch {
    // not JSON
  }
  return `The gateway answered ${res.status}.`;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}
