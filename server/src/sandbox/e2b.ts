// E2B cloud sandboxes (#170): its platform API (https://api.e2b.app, X-API-Key) and each sandbox's envd (through
// https://sandbox.e2b.app, Connect RPC with the sandbox's access token) as a RemoteBackend. Paused is E2B's stopped.
import { type RemoteBackend, VendorError, vendorFetch } from "./remote.ts";
import type { ExecSink, SandboxEntry } from "./types.ts";

export const E2B_API = "https://api.e2b.app";
export const E2B_ENVD = "https://sandbox.e2b.app";
const ENVD_PORT = "49983";
/** How long a sandbox lives after each wake, in seconds (E2B's own limit applies). */
const LIFETIME_S = 3600;

/** One Connect streaming envelope: a flags byte, a 4-byte big-endian length, the JSON. */
export function envelope(message: unknown, flags = 0): Uint8Array<ArrayBuffer> {
  const json = Buffer.from(JSON.stringify(message));
  const head = Buffer.alloc(5);
  head.writeUInt8(flags, 0);
  head.writeUInt32BE(json.length, 1);
  return Uint8Array.from(Buffer.concat([head, json]));
}

/** Reads Connect envelopes from a stream, yielding each message and whether it ends the stream. */
export async function* envelopes(
  stream: AsyncIterable<Uint8Array>,
): AsyncGenerator<{ end: boolean; message: unknown }> {
  let buf = Buffer.alloc(0);
  for await (const chunk of stream) {
    buf = Buffer.concat([buf, Buffer.from(chunk)]);
    while (buf.length >= 5) {
      const len = buf.readUInt32BE(1);
      if (buf.length < 5 + len) break;
      const flags = buf.readUInt8(0);
      const message: unknown = JSON.parse(buf.subarray(5, 5 + len).toString("utf8") || "{}");
      buf = buf.subarray(5 + len);
      yield { end: (flags & 2) !== 0, message };
    }
  }
}

interface E2bSandbox {
  sandboxID?: unknown;
  envdAccessToken?: unknown;
  trafficAccessToken?: unknown;
  domain?: unknown;
}

/** Where a sandbox's port is reached: E2B's per-port host. */
const defaultPreviewUrl = (port: number, id: string, domain: string | undefined) =>
  `https://${port}-${id}.${domain ?? "e2b.app"}`;

export class E2bBackend implements RemoteBackend {
  readonly id = "e2b";
  readonly home = "/home/user";
  private readonly api: string;
  private readonly envd: string;
  private readonly key: () => string | undefined;
  private readonly template: string;
  /** Each sandbox's envd access token, from its create or connect answer. */
  private readonly tokens = new Map<string, string>();
  /** Each sandbox's traffic token and domain (#170): its ports answer only with the token. */
  private readonly traffic = new Map<string, { token: string; domain: string | undefined }>();
  private readonly previewUrl: (port: number, id: string, domain: string | undefined) => string;

  constructor(opts: {
    apiKey: () => string | undefined;
    apiUrl?: string;
    envdUrl?: string;
    template?: string;
    /** Where a sandbox's port is reached; the emulator's tests give their own. */
    previewUrl?: (port: number, id: string, domain: string | undefined) => string;
  }) {
    this.key = opts.apiKey;
    this.api = (opts.apiUrl ?? E2B_API).replace(/\/+$/, "");
    this.envd = (opts.envdUrl ?? E2B_ENVD).replace(/\/+$/, "");
    this.template = opts.template ?? "base";
    this.previewUrl = opts.previewUrl ?? defaultPreviewUrl;
  }

  /**
   * A port of the sandbox, as the screen gateway reaches it (#170): the URL and the traffic token header. The token
   * is a secret: it goes only into that request.
   */
  preview(id: string, port: number): { url: string; headers: Record<string, string> } {
    const t = this.traffic.get(id);
    if (!t) throw new Error("E2B didn't give this sandbox a traffic token, so its desktop can't be reached.");
    return { url: this.previewUrl(port, id, t.domain), headers: { "e2b-traffic-access-token": t.token } };
  }

  private apiKey(): string {
    const key = this.key();
    if (!key) throw new Error("Add an E2B API key in Settings to use E2B sandboxes.");
    return key;
  }

  private async platform(method: string, path: string, signal: AbortSignal, body?: unknown): Promise<Response> {
    const key = this.apiKey();
    return vendorFetch(
      "E2B",
      `${this.api}${path}`,
      {
        method,
        headers: { "x-api-key": key, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal,
      },
      [key],
    );
  }

  private remember(s: E2bSandbox): string {
    if (typeof s.sandboxID !== "string") throw new Error("E2B didn't say which sandbox it is.");
    if (typeof s.envdAccessToken === "string") this.tokens.set(s.sandboxID, s.envdAccessToken);
    if (typeof s.trafficAccessToken === "string") {
      const domain = typeof s.domain === "string" && s.domain ? s.domain : undefined;
      this.traffic.set(s.sandboxID, { token: s.trafficAccessToken, domain });
    }
    return s.sandboxID;
  }

  /** A request to the sandbox's envd. */
  private sandbox(
    id: string,
    path: string,
    init: { method?: string; type?: string; body?: BodyInit; connect?: boolean },
    signal: AbortSignal,
  ): Promise<Response> {
    const token = this.tokens.get(id) ?? "";
    return vendorFetch(
      "E2B",
      `${this.envd}${path}`,
      {
        method: init.method ?? "GET",
        headers: {
          "e2b-sandbox-id": id,
          "e2b-sandbox-port": ENVD_PORT,
          ...(token ? { "x-access-token": token } : {}),
          ...(init.connect ? { "connect-protocol-version": "1" } : {}),
          ...(init.type ? { "content-type": init.type } : {}),
        },
        ...(init.body === undefined ? {} : { body: init.body }),
        signal,
      },
      [token, this.key() ?? ""],
    );
  }

  async create(botId: string, signal: AbortSignal): Promise<string> {
    const res = await this.platform("POST", "/sandboxes", signal, {
      templateID: this.template,
      timeout: LIFETIME_S,
      metadata: { "smartyprompts-bot": botId },
      // Private (#170): its ports answer only with the traffic token, and loopback-only services (VNC, DevTools)
      // aren't reachable from outside at all.
      network: { allowPublicTraffic: false, exposeLocalhostPorts: false },
    });
    return this.remember((await res.json()) as E2bSandbox);
  }

  async wake(id: string, signal: AbortSignal): Promise<"ok" | "gone"> {
    try {
      const res = await this.platform("POST", `/sandboxes/${encodeURIComponent(id)}/connect`, signal, {
        timeout: LIFETIME_S,
      });
      this.remember((await res.json()) as E2bSandbox);
      return "ok";
    } catch (err) {
      if (err instanceof VendorError && err.status === 404) return "gone";
      throw err;
    }
  }

  async stop(id: string, signal: AbortSignal): Promise<void> {
    try {
      await this.platform("POST", `/sandboxes/${encodeURIComponent(id)}/pause`, signal, {});
    } catch (err) {
      if (!(err instanceof VendorError && err.status === 409)) throw err; // already pausing or paused
    }
  }

  async destroy(id: string, signal: AbortSignal): Promise<void> {
    await this.platform("DELETE", `/sandboxes/${encodeURIComponent(id)}`, signal);
    this.tokens.delete(id);
    this.traffic.delete(id);
  }

  async run(
    id: string,
    command: string,
    opts: { cwd: string; env: Readonly<Record<string, string>> },
    out: ExecSink,
    signal: AbortSignal,
  ): Promise<number | null> {
    const res = await this.sandbox(
      id,
      "/process.Process/Start",
      {
        method: "POST",
        type: "application/connect+json",
        connect: true,
        body: envelope({
          process: { cmd: "/bin/bash", args: ["-l", "-c", command], envs: { ...opts.env }, cwd: opts.cwd },
          stdin: false,
        }),
      },
      signal,
    );
    if (!res.body) throw new Error("E2B sent no output stream.");
    let pid: number | undefined;
    let killed = false;
    const kill = () => {
      if (pid === undefined || killed) return;
      killed = true;
      this.sandbox(
        id,
        "/process.Process/SendSignal",
        {
          method: "POST",
          type: "application/json",
          connect: true,
          body: JSON.stringify({ process: { pid }, signal: "SIGNAL_SIGKILL" }),
        },
        AbortSignal.timeout(15_000),
      ).catch((err: unknown) =>
        console.warn(`Couldn't stop a command in E2B sandbox ${id}:`, err instanceof Error ? err.message : err),
      );
    };
    signal.addEventListener("abort", kill, { once: true });
    try {
      for await (const { end, message } of envelopes(res.body)) {
        const m = (message ?? {}) as { event?: Record<string, Record<string, unknown>>; error?: { message?: unknown } };
        if (end) {
          if (m.error) throw new Error(`The E2B command failed: ${String(m.error.message ?? "unknown")}`);
          break;
        }
        const ev = m.event ?? {};
        if (ev.start && typeof ev.start.pid === "number") pid = ev.start.pid;
        if (ev.data) {
          if (typeof ev.data.stdout === "string") out.stdout(Buffer.from(ev.data.stdout, "base64").toString("utf8"));
          if (typeof ev.data.stderr === "string") out.stderr(Buffer.from(ev.data.stderr, "base64").toString("utf8"));
        }
        // Protobuf JSON leaves out a zero, so an end without exitCode exited 0.
        if (ev.end) return typeof ev.end.exitCode === "number" ? ev.end.exitCode : 0;
      }
      signal.throwIfAborted();
      throw new Error("E2B's output stream ended without the command's end.");
    } finally {
      signal.removeEventListener("abort", kill);
      if (signal.aborted) kill();
    }
  }

  async read(id: string, path: string, signal: AbortSignal): Promise<Uint8Array> {
    const res = await this.sandbox(id, `/files?path=${encodeURIComponent(path)}`, {}, signal);
    return new Uint8Array(await res.arrayBuffer());
  }

  async write(id: string, path: string, data: Uint8Array, signal: AbortSignal): Promise<void> {
    await this.sandbox(
      id,
      `/files?path=${encodeURIComponent(path)}`,
      { method: "POST", type: "application/octet-stream", body: Uint8Array.from(data) },
      signal,
    );
  }

  async list(id: string, path: string, signal: AbortSignal): Promise<SandboxEntry[]> {
    const res = await this.sandbox(
      id,
      "/filesystem.Filesystem/ListDir",
      { method: "POST", type: "application/json", connect: true, body: JSON.stringify({ path, depth: 1 }) },
      signal,
    );
    const body = (await res.json()) as { entries?: unknown };
    const out: SandboxEntry[] = [];
    for (const e of Array.isArray(body.entries) ? body.entries : []) {
      if (typeof e !== "object" || e === null) continue;
      const f = e as { name?: unknown; type?: unknown; size?: unknown };
      if (typeof f.name !== "string") continue;
      if (f.type === "FILE_TYPE_DIRECTORY") out.push({ name: f.name, kind: "dir", size: 0 });
      else if (f.type === "FILE_TYPE_FILE") out.push({ name: f.name, kind: "file", size: Number(f.size ?? 0) });
    }
    return out;
  }
}
