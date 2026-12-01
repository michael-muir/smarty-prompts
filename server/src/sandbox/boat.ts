// Boat cloud sandboxes (#170): its HTTP API (https://boat.dev/api/v1, a bearer `boat_…` key) as a RemoteBackend.
// Commands start detached and their output is read from the attach stream (NDJSON), so Stop can end them.
import { pause, type RemoteBackend, vendorFetch } from "./remote.ts";
import type { ExecSink, SandboxEntry } from "./types.ts";

export const BOAT_API = "https://boat.dev/api/v1";
const READY = new Set(["ready", "idle", "running"]);
const STARTING = new Set(["init", "provisioning", "provisioned", "cloning", "archiving"]);
const READY_WAIT_MS = 5 * 60_000;

interface BoatSandbox {
  id?: unknown;
  state?: unknown;
  error?: unknown;
}

export class BoatBackend implements RemoteBackend {
  readonly id = "boat";
  readonly home = "/home/user";
  private readonly base: string;
  private readonly key: () => string | undefined;
  private readonly pollMs: number;

  constructor(opts: { apiKey: () => string | undefined; baseUrl?: string; pollMs?: number }) {
    this.key = opts.apiKey;
    this.base = (opts.baseUrl ?? BOAT_API).replace(/\/+$/, "");
    this.pollMs = opts.pollMs ?? 1000;
  }

  private async call(method: string, path: string, signal: AbortSignal, body?: unknown): Promise<Response> {
    const key = this.key();
    if (!key) throw new Error("Add a Boat API key in Settings to use Boat sandboxes.");
    return vendorFetch(
      "Boat",
      `${this.base}${path}`,
      {
        method,
        headers: {
          authorization: `Bearer ${key}`,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal,
      },
      [key],
    );
  }

  private async json(
    method: string,
    path: string,
    signal: AbortSignal,
    body?: unknown,
  ): Promise<Record<string, unknown>> {
    const res = await this.call(method, path, signal, body);
    const parsed: unknown = await res.json();
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  }

  private async state(id: string, signal: AbortSignal): Promise<string | undefined> {
    try {
      const body = await this.json("GET", `/sandboxes/${encodeURIComponent(id)}`, signal);
      const sandbox = (body.sandbox ?? body) as BoatSandbox;
      return typeof sandbox.state === "string" ? sandbox.state : "unknown";
    } catch (err) {
      if (err instanceof Error && "status" in err && err.status === 404) return undefined;
      throw err;
    }
  }

  private async untilReady(id: string, signal: AbortSignal): Promise<void> {
    const deadline = Date.now() + READY_WAIT_MS;
    for (;;) {
      const state = await this.state(id, signal);
      if (state && READY.has(state)) return;
      if (!state || !STARTING.has(state) || Date.now() > deadline) {
        throw new Error(`The Boat sandbox didn't start (${state ?? "gone"}).`);
      }
      await pause(this.pollMs, signal);
    }
  }

  async create(botId: string, signal: AbortSignal): Promise<string> {
    const body = await this.json("POST", "/sandboxes", signal, {
      name: `smartyprompts-${botId}`,
      labels: { "smartyprompts-bot": botId },
      ttlSeconds: null,
    });
    const id = (body.sandbox as BoatSandbox | undefined)?.id;
    if (typeof id !== "string") throw new Error("Boat didn't say which sandbox it made.");
    await this.untilReady(id, signal);
    return id;
  }

  async wake(id: string, signal: AbortSignal): Promise<"ok" | "gone"> {
    const state = await this.state(id, signal);
    if (!state || state === "error" || state === "cancelled") return "gone";
    if (state === "archived") await this.json("POST", `/sandboxes/${encodeURIComponent(id)}/resume`, signal, {});
    await this.untilReady(id, signal);
    return "ok";
  }

  async stop(id: string, signal: AbortSignal): Promise<void> {
    await this.json("POST", `/sandboxes/${encodeURIComponent(id)}/stop`, signal, {});
  }

  async destroy(id: string, signal: AbortSignal): Promise<void> {
    await this.call("DELETE", `/sandboxes/${encodeURIComponent(id)}`, signal);
  }

  async run(
    id: string,
    command: string,
    opts: { cwd: string; env: Readonly<Record<string, string>> },
    out: ExecSink,
    signal: AbortSignal,
  ): Promise<number | null> {
    const sb = `/sandboxes/${encodeURIComponent(id)}`;
    const started = await this.json("POST", `${sb}/commands`, signal, {
      command,
      cwd: opts.cwd,
      env: opts.env,
      detached: true,
    });
    const pid = started.processId;
    if (typeof pid !== "number") throw new Error("Boat didn't start the command.");
    const kill = () => {
      // A fresh signal: the run's has fired.
      this.call("DELETE", `${sb}/commands/${pid}`, AbortSignal.timeout(15_000)).catch((err: unknown) =>
        console.warn(`Couldn't stop a command in Boat sandbox ${id}:`, err instanceof Error ? err.message : err),
      );
    };
    signal.addEventListener("abort", kill, { once: true });
    try {
      let offsets = { stdoutOffset: 0, stderrOffset: 0 };
      for (;;) {
        const res = await this.call(
          "GET",
          `${sb}/commands/${pid}/stream?stdoutOffset=${offsets.stdoutOffset}&stderrOffset=${offsets.stderrOffset}`,
          signal,
        );
        const end = await readFrames(res, out);
        if (end.kind === "exit") return end.exitCode;
        if (end.kind === "error") throw new Error(`The Boat command failed: ${end.message}`);
        offsets = end.offsets; // reconnect
      }
    } finally {
      signal.removeEventListener("abort", kill);
    }
  }

  async read(id: string, path: string, signal: AbortSignal): Promise<Uint8Array> {
    const q = `path=${encodeURIComponent(path)}&encoding=base64`;
    const body = await this.json("GET", `/sandboxes/${encodeURIComponent(id)}/files?${q}`, signal);
    if (typeof body.content !== "string") throw new Error("Boat didn't send the file.");
    return new Uint8Array(Buffer.from(body.content, "base64"));
  }

  async write(id: string, path: string, data: Uint8Array, signal: AbortSignal): Promise<void> {
    await this.json("PUT", `/sandboxes/${encodeURIComponent(id)}/files`, signal, {
      path,
      content: Buffer.from(data).toString("base64"),
      encoding: "base64",
    });
  }

  async list(id: string, path: string, signal: AbortSignal): Promise<SandboxEntry[]> {
    const body = await this.json(
      "GET",
      `/sandboxes/${encodeURIComponent(id)}/files/list?path=${encodeURIComponent(path)}`,
      signal,
    );
    const files = Array.isArray(body.files) ? body.files : [];
    const out: SandboxEntry[] = [];
    for (const f of files) {
      if (typeof f !== "object" || f === null) continue;
      const e = f as { name?: unknown; isDir?: unknown; isSymlink?: unknown; size?: unknown };
      if (typeof e.name !== "string" || e.isSymlink === true) continue;
      out.push({
        name: e.name,
        kind: e.isDir === true ? "dir" : "file",
        size: e.isDir === true ? 0 : Number(e.size ?? 0),
      });
    }
    return out;
  }
}

type StreamEnd =
  | { kind: "exit"; exitCode: number | null }
  | { kind: "error"; message: string }
  | { kind: "reconnect"; offsets: { stdoutOffset: number; stderrOffset: number } };

/** Reads an attach stream's NDJSON frames, passing output on, until its last frame. */
async function readFrames(res: Response, out: ExecSink): Promise<StreamEnd> {
  if (!res.body) throw new Error("Boat sent no output stream.");
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    let nl = buf.indexOf("\n");
    while (nl >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      nl = buf.indexOf("\n");
      if (!line) continue;
      const f = JSON.parse(line) as Record<string, unknown>;
      if (f.type === "stdout" && typeof f.data === "string") out.stdout(f.data);
      else if (f.type === "stderr" && typeof f.data === "string") out.stderr(f.data);
      else if (f.type === "exit") return { kind: "exit", exitCode: typeof f.exitCode === "number" ? f.exitCode : null };
      else if (f.type === "error") return { kind: "error", message: String(f.message ?? f.error ?? "unknown") };
      else if (f.type === "reconnect") {
        return {
          kind: "reconnect",
          offsets: { stdoutOffset: Number(f.stdoutOffset ?? 0), stderrOffset: Number(f.stderrOffset ?? 0) },
        };
      }
    }
  }
  return { kind: "error", message: "the output stream ended early" };
}
