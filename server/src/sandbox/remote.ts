// Cloud sandboxes (#170): what E2B, Daytona and Boat have in common. A vendor supplies a small RemoteBackend (its
// HTTP calls); this turns it into a SandboxProvider with workspace paths, import and export, the bot-to-sandbox id map,
// timeouts and aborts. Keys only ever go in request headers, and are cut out of every error.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, posix } from "node:path";
import { checkBotId } from "../computer.ts";
import { insideWorkspace } from "./docker.ts";
import type {
  ExecRequest,
  ExecResult,
  ExecSink,
  SandboxEntry,
  SandboxFiles,
  SandboxHandle,
  SandboxProvider,
} from "./types.ts";

export type RemoteId = "e2b" | "daytona" | "boat";

export interface RemoteBackend {
  readonly id: RemoteId;
  /** The workspace's absolute path inside the sandbox. */
  readonly home: string;
  /** Makes a new sandbox for the bot and waits until it's ready; returns the vendor's id. */
  create(botId: string, signal: AbortSignal): Promise<string>;
  /** Makes sure the sandbox runs (starting or resuming it); "gone" when the vendor no longer has it. */
  wake(sandboxId: string, signal: AbortSignal): Promise<"ok" | "gone">;
  stop(sandboxId: string, signal: AbortSignal): Promise<void>;
  destroy(sandboxId: string, signal: AbortSignal): Promise<void>;
  /**
   * Runs a shell command line, streaming its output; resolves with its exit code. When `signal` fires, it stops the
   * command on the vendor and rejects.
   */
  run(
    sandboxId: string,
    command: string,
    opts: { cwd: string; env: Readonly<Record<string, string>> },
    out: ExecSink,
    signal: AbortSignal,
  ): Promise<number | null>;
  read(sandboxId: string, path: string, signal: AbortSignal): Promise<Uint8Array>;
  /** Writes a file; its folder exists already. */
  write(sandboxId: string, path: string, data: Uint8Array, signal: AbortSignal): Promise<void>;
  list(sandboxId: string, path: string, signal: AbortSignal): Promise<SandboxEntry[]>;
}

/** One argument for a POSIX shell. */
export function shQuote(arg: string): string {
  return /^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", `'"'"'`)}'`;
}

export const commandLine = (argv: readonly string[]) => argv.map(shQuote).join(" ");

/** Errors from a vendor, with the key cut out wherever it appears. */
export class VendorError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/**
 * A request to a vendor: JSON in and out unless `raw`. A non-2xx answer throws a VendorError whose message is the
 * vendor's own, with `secret` (the key, the sandbox token) cut out.
 */
export async function vendorFetch(
  vendor: string,
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: BodyInit; signal: AbortSignal },
  secrets: readonly string[],
): Promise<Response> {
  const clean = (text: string) => secrets.reduce((t, s) => (s ? t.replaceAll(s, "[key]") : t), text);
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch (err) {
    if (init.signal.aborted) throw err;
    throw new VendorError(0, clean(`Couldn't reach ${vendor}: ${err instanceof Error ? err.message : String(err)}`));
  }
  if (res.ok) return res;
  const text = await res.text().catch(() => "");
  let message = text.slice(0, 500);
  try {
    const body = JSON.parse(text) as { message?: unknown; error?: unknown };
    if (typeof body.message === "string") message = body.message;
    else if (typeof body.error === "string") message = body.error;
  } catch {
    // not JSON: the text as it is
  }
  throw new VendorError(res.status, clean(`${vendor} answered ${res.status}: ${message || res.statusText}`));
}

/** Which vendor sandbox each bot has, in DATA_DIR/sandboxes.json. */
export class SandboxIds {
  private readonly file: string;
  private map: Record<string, string>;

  constructor(dataDir: string) {
    this.file = join(dataDir, "sandboxes.json");
    this.map = {};
    if (existsSync(this.file)) {
      try {
        const parsed: unknown = JSON.parse(readFileSync(this.file, "utf8"));
        if (typeof parsed === "object" && parsed !== null) {
          for (const [k, v] of Object.entries(parsed)) if (typeof v === "string") this.map[k] = v;
        }
      } catch (err) {
        console.warn(`Couldn't read ${this.file}; bots will get new cloud sandboxes`, err);
      }
    }
  }

  get(provider: RemoteId, botId: string): string | undefined {
    return this.map[`${provider}/${botId}`];
  }

  set(provider: RemoteId, botId: string, id: string | undefined): void {
    const key = `${provider}/${botId}`;
    if (id === undefined) delete this.map[key];
    else this.map[key] = id;
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.map, null, 2));
    renameSync(tmp, this.file);
  }
}

const DEFAULT_TIMEOUT_MS = 10 * 60_000;

export class RemoteSandboxProvider implements SandboxProvider {
  readonly id: RemoteId;
  readonly files: SandboxFiles;
  private readonly backend: RemoteBackend;
  private readonly ids: SandboxIds;
  /** One ensure at a time per bot, so two runs don't both create a sandbox. */
  private readonly pending = new Map<string, Promise<string>>();

  constructor(backend: RemoteBackend, ids: SandboxIds) {
    this.backend = backend;
    this.id = backend.id;
    this.ids = ids;
    this.files = this.makeFiles();
  }

  private sandboxOf(h: SandboxHandle): string {
    const id = this.ids.get(this.id, h.botId);
    if (!id) throw new Error(`${h.botId} has no ${this.id} sandbox.`);
    return id;
  }

  private remotePath(rel: string): string {
    insideWorkspace("/", rel); // the same lexical check as the docker provider
    return posix.join(this.backend.home, ...rel.split("/").filter(Boolean));
  }

  async ensure(botId: string, signal: AbortSignal): Promise<SandboxHandle> {
    checkBotId(botId);
    let work = this.pending.get(botId);
    if (!work) {
      work = this.ensureNow(botId, signal).finally(() => this.pending.delete(botId));
      this.pending.set(botId, work);
    }
    await work;
    return { botId, provider: this.id, home: this.backend.home, workspaceDir: "" };
  }

  private async ensureNow(botId: string, signal: AbortSignal): Promise<string> {
    const known = this.ids.get(this.id, botId);
    if (known && (await this.backend.wake(known, signal)) === "ok") return known;
    const id = await this.backend.create(botId, signal);
    this.ids.set(this.id, botId, id);
    return id;
  }

  async stop(h: SandboxHandle, signal: AbortSignal): Promise<void> {
    await this.backend.stop(this.sandboxOf(h), signal);
  }

  async destroy(h: SandboxHandle, signal: AbortSignal): Promise<void> {
    const id = this.ids.get(this.id, h.botId);
    if (!id) return;
    try {
      await this.backend.destroy(id, signal);
    } catch (err) {
      if (!(err instanceof VendorError && err.status === 404)) throw err;
    }
    this.ids.set(this.id, h.botId, undefined);
  }

  async exec(h: SandboxHandle, req: ExecRequest, out: ExecSink, signal: AbortSignal): Promise<ExecResult> {
    if (signal.aborted) return { exitCode: null, timedOut: false, aborted: true };
    const id = this.sandboxOf(h);
    const timeout = AbortSignal.timeout(req.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const both = AbortSignal.any([signal, timeout]);
    try {
      const exitCode = await this.backend.run(
        id,
        commandLine(req.argv),
        { cwd: req.cwd ?? this.backend.home, env: req.env ?? {} },
        out,
        both,
      );
      return { exitCode, timedOut: false, aborted: false };
    } catch (err) {
      if (signal.aborted) return { exitCode: null, timedOut: false, aborted: true };
      if (timeout.aborted) return { exitCode: null, timedOut: true, aborted: false };
      throw err;
    }
  }

  private makeFiles(): SandboxFiles {
    const b = this.backend;
    const mkdirs = async (id: string, dir: string, signal: AbortSignal) => {
      if (dir === b.home || !dir.startsWith(`${b.home}/`)) return;
      const code = await b.run(id, commandLine(["mkdir", "-p", dir]), { cwd: b.home, env: {} }, quiet, signal);
      if (code !== 0) throw new Error(`Couldn't make the folder ${dir}.`);
    };
    const write = async (h: SandboxHandle, path: string, data: Uint8Array, signal: AbortSignal) => {
      const id = this.sandboxOf(h);
      const full = this.remotePath(path);
      await mkdirs(id, posix.dirname(full), signal);
      await b.write(id, full, data, signal);
    };
    const walk = async (id: string, dir: string, rel: string, signal: AbortSignal, found: string[]) => {
      for (const e of await b.list(id, dir, signal)) {
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.kind === "dir") await walk(id, posix.join(dir, e.name), r, signal, found);
        else found.push(r);
      }
    };
    return {
      list: async (h, path, signal) => {
        const entries = await b.list(this.sandboxOf(h), this.remotePath(path), signal);
        return entries.sort((x, y) => x.name.localeCompare(y.name));
      },
      read: async (h, path, signal) => {
        const full = this.remotePath(path);
        return b.read(this.sandboxOf(h), full, signal);
      },
      write,
      importWorkspace: async (h, fromDir, signal) => {
        const files: string[] = [];
        const local = async (dir: string, rel: string) => {
          for (const d of await readdir(dir, { withFileTypes: true })) {
            const r = rel ? `${rel}/${d.name}` : d.name;
            if (d.isDirectory()) await local(join(dir, d.name), r);
            else if (d.isFile()) files.push(r);
          }
        };
        await local(fromDir, "");
        for (const r of files) {
          signal.throwIfAborted();
          await write(h, r, new Uint8Array(await readFile(join(fromDir, ...r.split("/")))), signal);
        }
      },
      exportWorkspace: async (h, toDir, signal) => {
        const id = this.sandboxOf(h);
        const files: string[] = [];
        await walk(id, b.home, "", signal, files);
        await mkdir(toDir, { recursive: true });
        for (const r of files) {
          const target = join(toDir, ...r.split("/"));
          await mkdir(dirname(target), { recursive: true });
          await writeFile(target, await b.read(id, posix.join(b.home, r), signal));
        }
      },
    };
  }
}

const quiet: ExecSink = { stdout: () => {}, stderr: () => {} };

/** Waits `ms`, or rejects when `signal` fires. */
export function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const t = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
