// Daytona cloud sandboxes (#170): its API (https://app.daytona.io/api) and each sandbox's toolbox (at the sandbox's
// toolboxProxyUrl) as a RemoteBackend. A command runs in a session of its own, so Stop can end it by deleting the
// session; its output is read by polling the command's logs.
import { randomBytes } from "node:crypto";
import { pause, type RemoteBackend, shQuote, VendorError, vendorFetch } from "./remote.ts";
import type { ExecSink, SandboxEntry } from "./types.ts";

export const DAYTONA_API = "https://app.daytona.io/api";
const STARTING = new Set([
  "creating",
  "restoring",
  "starting",
  "pulling_snapshot",
  "pending_build",
  "building_snapshot",
  "resuming",
]);
const STOPPED = new Set(["stopped", "archived", "paused", "stopping", "archiving", "pausing"]);
const READY_WAIT_MS = 5 * 60_000;

interface DaytonaSandbox {
  id?: unknown;
  state?: unknown;
  toolboxProxyUrl?: unknown;
}

export class DaytonaBackend implements RemoteBackend {
  readonly id = "daytona";
  /** The default user's home in Daytona's sandbox image. */
  readonly home = "/home/daytona";
  private readonly base: string;
  private readonly key: () => string | undefined;
  private readonly pollMs: number;
  private readonly toolbox = new Map<string, string>();

  constructor(opts: { apiKey: () => string | undefined; baseUrl?: string; pollMs?: number }) {
    this.key = opts.apiKey;
    this.base = (opts.baseUrl ?? DAYTONA_API).replace(/\/+$/, "");
    this.pollMs = opts.pollMs ?? 500;
  }

  private async call(
    url: string,
    init: { method?: string; body?: BodyInit; type?: string },
    signal: AbortSignal,
  ): Promise<Response> {
    const key = this.key();
    if (!key) throw new Error("Add a Daytona API key in Settings to use Daytona sandboxes.");
    return vendorFetch(
      "Daytona",
      url,
      {
        method: init.method ?? "GET",
        headers: { authorization: `Bearer ${key}`, ...(init.type ? { "content-type": init.type } : {}) },
        ...(init.body === undefined ? {} : { body: init.body }),
        signal,
      },
      [key],
    );
  }

  private async api(method: string, path: string, signal: AbortSignal, body?: unknown): Promise<DaytonaSandbox> {
    const res = await this.call(
      `${this.base}${path}`,
      { method, ...(body === undefined ? {} : { body: JSON.stringify(body), type: "application/json" }) },
      signal,
    );
    const text = await res.text();
    return text ? (JSON.parse(text) as DaytonaSandbox) : {};
  }

  private remember(s: DaytonaSandbox): void {
    if (typeof s.id === "string" && typeof s.toolboxProxyUrl === "string") {
      this.toolbox.set(s.id, `${s.toolboxProxyUrl.replace(/\/+$/, "")}/${s.id}`);
    }
  }

  private async get(id: string, signal: AbortSignal): Promise<DaytonaSandbox | undefined> {
    try {
      const s = await this.api("GET", `/sandbox/${encodeURIComponent(id)}`, signal);
      this.remember(s);
      return s;
    } catch (err) {
      if (err instanceof VendorError && err.status === 404) return undefined;
      throw err;
    }
  }

  private async untilStarted(id: string, signal: AbortSignal): Promise<void> {
    const deadline = Date.now() + READY_WAIT_MS;
    for (;;) {
      const state = (await this.get(id, signal))?.state;
      if (state === "started") return;
      if (typeof state !== "string" || !STARTING.has(state) || Date.now() > deadline) {
        throw new Error(`The Daytona sandbox didn't start (${String(state ?? "gone")}).`);
      }
      await pause(this.pollMs, signal);
    }
  }

  private async tools(id: string, signal: AbortSignal): Promise<string> {
    const known = this.toolbox.get(id);
    if (known) return known;
    await this.get(id, signal);
    const found = this.toolbox.get(id);
    if (!found) throw new Error("Daytona didn't say where the sandbox's toolbox is.");
    return found;
  }

  async create(botId: string, signal: AbortSignal): Promise<string> {
    const s = await this.api("POST", "/sandbox", signal, {
      name: `smartyprompts-${botId}`,
      labels: { "smartyprompts-bot": botId },
    });
    if (typeof s.id !== "string") throw new Error("Daytona didn't say which sandbox it made.");
    this.remember(s);
    await this.untilStarted(s.id, signal);
    return s.id;
  }

  async wake(id: string, signal: AbortSignal): Promise<"ok" | "gone"> {
    const s = await this.get(id, signal);
    const state = typeof s?.state === "string" ? s.state : undefined;
    if (!state || ["error", "build_failed", "destroyed", "destroying", "unknown"].includes(state)) return "gone";
    if (STOPPED.has(state)) await this.api("POST", `/sandbox/${encodeURIComponent(id)}/start`, signal);
    await this.untilStarted(id, signal);
    return "ok";
  }

  async stop(id: string, signal: AbortSignal): Promise<void> {
    await this.api("POST", `/sandbox/${encodeURIComponent(id)}/stop`, signal);
  }

  async destroy(id: string, signal: AbortSignal): Promise<void> {
    await this.api("DELETE", `/sandbox/${encodeURIComponent(id)}`, signal);
    this.toolbox.delete(id);
  }

  async run(
    id: string,
    command: string,
    opts: { cwd: string; env: Readonly<Record<string, string>> },
    out: ExecSink,
    signal: AbortSignal,
  ): Promise<number | null> {
    const tb = await this.tools(id, signal);
    const session = `smarty-${randomBytes(6).toString("hex")}`;
    const json = (body: unknown) => ({ body: JSON.stringify(body), type: "application/json" });
    await this.call(`${tb}/process/session`, { method: "POST", ...json({ sessionId: session }) }, signal);
    const end = () =>
      this.call(`${tb}/process/session/${session}`, { method: "DELETE" }, AbortSignal.timeout(15_000)).catch(
        (err: unknown) =>
          console.warn(`Couldn't end a command in Daytona sandbox ${id}:`, err instanceof Error ? err.message : err),
      );
    try {
      // The values reach the sandbox's own shell only: nothing on this computer sees them.
      const env = Object.entries(opts.env).map(([k, v]) => `export ${k}=${shQuote(v)}; `);
      const line = `${env.join("")}cd ${shQuote(opts.cwd)} && ${command}`;
      const started = (await (
        await this.call(
          `${tb}/process/session/${session}/exec`,
          { method: "POST", ...json({ command: line, runAsync: true }) },
          signal,
        )
      ).json()) as { cmdId?: unknown };
      if (typeof started.cmdId !== "string") throw new Error("Daytona didn't start the command.");
      const cmd = `${tb}/process/session/${session}/command/${encodeURIComponent(started.cmdId)}`;
      let sentOut = 0;
      let sentErr = 0;
      const flush = async () => {
        const logs = (await (await this.call(`${cmd}/logs`, {}, signal)).json()) as {
          stdout?: unknown;
          stderr?: unknown;
        };
        const o = typeof logs.stdout === "string" ? logs.stdout : "";
        const e = typeof logs.stderr === "string" ? logs.stderr : "";
        if (o.length > sentOut) out.stdout(o.slice(sentOut));
        if (e.length > sentErr) out.stderr(e.slice(sentErr));
        sentOut = Math.max(sentOut, o.length);
        sentErr = Math.max(sentErr, e.length);
      };
      for (;;) {
        const status = (await (await this.call(cmd, {}, signal)).json()) as { exitCode?: unknown };
        await flush();
        if (typeof status.exitCode === "number") return status.exitCode;
        await pause(this.pollMs, signal);
      }
    } finally {
      await end();
    }
  }

  async read(id: string, path: string, signal: AbortSignal): Promise<Uint8Array> {
    const tb = await this.tools(id, signal);
    const res = await this.call(`${tb}/files/download?path=${encodeURIComponent(path)}`, {}, signal);
    return new Uint8Array(await res.arrayBuffer());
  }

  async write(id: string, path: string, data: Uint8Array, signal: AbortSignal): Promise<void> {
    const tb = await this.tools(id, signal);
    const form = new FormData();
    form.append("file", new Blob([Uint8Array.from(data)]), path.split("/").pop() ?? "file");
    await this.call(`${tb}/files/upload-v2?path=${encodeURIComponent(path)}`, { method: "POST", body: form }, signal);
  }

  async list(id: string, path: string, signal: AbortSignal): Promise<SandboxEntry[]> {
    const tb = await this.tools(id, signal);
    const res = await this.call(`${tb}/files?path=${encodeURIComponent(path)}`, {}, signal);
    const items: unknown = await res.json();
    const out: SandboxEntry[] = [];
    for (const f of Array.isArray(items) ? items : []) {
      if (typeof f !== "object" || f === null) continue;
      const e = f as { name?: unknown; isDir?: unknown; size?: unknown };
      if (typeof e.name !== "string") continue;
      out.push({
        name: e.name,
        kind: e.isDir === true ? "dir" : "file",
        size: e.isDir === true ? 0 : Number(e.size ?? 0),
      });
    }
    return out;
  }
}
