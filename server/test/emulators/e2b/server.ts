// An E2B emulator (#170): the platform routes (/sandboxes…) and envd's routes (Connect RPC and /files) the provider
// uses, with the shapes of E2B's API reference and envd's protobuf (checked 2026-12-01), over a folder per sandbox.
// The desktop (#170): its start and probe lines are built in, and the per-port preview host is served at
// /preview/<port>-<sandboxID>, behind the traffic token, as an echoing WebSocket.
import type { ChildProcess } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import type { Duplex } from "node:stream";
import { envelope } from "../../../src/sandbox/e2b.ts";
import { body, FakeSandbox, sendJson } from "../sandbox-kit.ts";

interface Box {
  fs: FakeSandbox;
  state: "running" | "paused";
  token: string;
  traffic: string;
  procs: Map<number, ChildProcess>;
  /** The desktop was started, and with what environment and command line (#170). */
  desktop?: { envs: Record<string, string>; line: string };
}

const HOME = "/home/user";
const fail = (res: ServerResponse, code: number, message: string) => sendJson(res, code, { code, message });

/** One envelope's JSON from a Connect streaming request body. */
function unwrap(raw: Buffer): unknown {
  const len = raw.readUInt32BE(1);
  return JSON.parse(raw.subarray(5, 5 + len).toString("utf8"));
}

export async function startE2bEmulator(opts: { key: string }) {
  const boxes = new Map<string, Box>();
  /** Each create request's body, to check what the provider asks for. */
  const creates: unknown[] = [];
  let seq = 0;
  let pidSeq = 100;
  const view = (id: string, b: Box) => ({
    templateID: "base",
    sandboxID: id,
    clientID: "emulated",
    envdVersion: "0.2.0",
    envdAccessToken: b.token,
    trafficAccessToken: b.traffic,
    domain: null,
    cpuCount: 2,
    memoryMB: 512,
  });

  const server: Server = createServer((req, res) => {
    void (async () => {
      const u = new URL(req.url ?? "/", "http://x");
      const method = req.method ?? "GET";
      const raw = await body(req);

      // envd: chosen by the sandbox headers, as E2B's shared sandbox host does.
      const sid = req.headers["e2b-sandbox-id"];
      if (typeof sid === "string") {
        const b = boxes.get(sid);
        if (!b) return sendJson(res, 502, { sandboxId: sid, message: "The sandbox was not found", code: 502 });
        if (req.headers["x-access-token"] !== b.token) return fail(res, 401, "unauthorized");
        if (b.state !== "running")
          return sendJson(res, 502, { sandboxId: sid, message: "The sandbox is paused", code: 502 });
        if (u.pathname === "/process.Process/Start" && method === "POST") {
          const start = unwrap(raw) as {
            process: { cmd: string; args?: string[]; envs?: Record<string, string>; cwd?: string };
          };
          const line = start.process.args?.[2] ?? "";
          res.writeHead(200, { "content-type": "application/connect+json" });
          const pid = ++pidSeq;
          res.write(envelope({ event: { start: { pid } } }));
          // The desktop's lines (#170): starting it, and probing its WebSocket port.
          let builtin: number | undefined;
          if (line.includes("box-desktop")) {
            b.desktop = { envs: { ...start.process.envs }, line };
            builtin = 0;
          } else if (line.includes("/dev/tcp/127.0.0.1/6080")) builtin = b.desktop ? 0 : 1;
          if (builtin !== undefined) {
            const end = { exited: true, status: `exit status ${builtin}`, ...(builtin ? { exitCode: builtin } : {}) };
            res.write(envelope({ event: { end } }));
            res.end(envelope({}, 2));
            return;
          }
          const child = b.fs.start(line, start.process.cwd ?? HOME, start.process.envs ?? {});
          if (!child) {
            res.write(envelope({ event: { end: { exited: true, status: "exit status 0" } } }));
            res.end(envelope({}, 2));
            return;
          }
          b.procs.set(pid, child);
          child.stdout?.on("data", (d: Buffer) =>
            res.write(envelope({ event: { data: { stdout: d.toString("base64") } } })),
          );
          child.stderr?.on("data", (d: Buffer) =>
            res.write(envelope({ event: { data: { stderr: d.toString("base64") } } })),
          );
          child.on("close", (code) => {
            b.procs.delete(pid);
            // Protobuf JSON leaves a zero out.
            const end = {
              exited: code !== null,
              status: `exit status ${code ?? -1}`,
              ...(code ? { exitCode: code } : {}),
            };
            res.write(envelope({ event: { end } }));
            res.end(envelope({}, 2));
          });
          return;
        }
        if (u.pathname === "/process.Process/SendSignal" && method === "POST") {
          const sig = JSON.parse(raw.toString()) as { process: { pid: number }; signal: string };
          b.procs.get(sig.process.pid)?.kill("SIGKILL");
          return sendJson(res, 200, {});
        }
        if (u.pathname === "/filesystem.Filesystem/ListDir" && method === "POST") {
          const { path } = JSON.parse(raw.toString()) as { path: string };
          const host = b.fs.host(path);
          if (!host) return sendJson(res, 400, { code: "invalid_argument", message: "bad path" });
          try {
            const entries = readdirSync(host, { withFileTypes: true }).map((d) => ({
              name: d.name,
              type: d.isDirectory() ? "FILE_TYPE_DIRECTORY" : "FILE_TYPE_FILE",
              path: `${path}/${d.name}`,
              size: d.isFile() ? statSync(join(host, d.name)).size : 0,
              mode: 420,
              permissions: "-rw-r--r--",
              owner: "user",
              group: "user",
              modifiedTime: new Date(0).toISOString(),
            }));
            return sendJson(res, 200, { entries });
          } catch {
            return sendJson(res, 404, { code: "not_found", message: "directory not found" });
          }
        }
        if (u.pathname === "/files") {
          const host = b.fs.host(u.searchParams.get("path") ?? "");
          if (!host) return fail(res, 400, "bad path");
          if (method === "POST") {
            mkdirSync(dirname(host), { recursive: true });
            writeFileSync(host, raw);
            const path = u.searchParams.get("path") ?? "";
            return sendJson(res, 200, [{ path, name: path.split("/").pop(), type: "file" }]);
          }
          let bytes: Buffer;
          try {
            bytes = readFileSync(host);
          } catch {
            return fail(res, 404, "file not found");
          }
          res.writeHead(200, { "content-type": "application/octet-stream" });
          res.end(bytes);
          return;
        }
        return fail(res, 404, "not found");
      }

      // The platform API.
      if (req.headers["x-api-key"] !== opts.key) return fail(res, 401, "Invalid API key");
      const m = /^\/sandboxes(?:\/([\w-]+))?(\/connect|\/pause)?$/.exec(u.pathname);
      if (!m) return fail(res, 404, "not found");
      const [, id, action] = m;
      if (!id && method === "POST") {
        const newId = `i${++seq}emulated`;
        creates.push(JSON.parse(raw.toString() || "{}"));
        const b: Box = {
          fs: new FakeSandbox(HOME),
          state: "running",
          token: `tok-${seq}`,
          traffic: `traffic-${seq}-secret`,
          procs: new Map(),
        };
        mkdirSync(b.fs.root, { recursive: true });
        boxes.set(newId, b);
        return sendJson(res, 201, view(newId, b));
      }
      const b = id ? boxes.get(id) : undefined;
      if (!id || !b) return fail(res, 404, `sandbox "${id ?? ""}" not found`);
      if (!action && method === "DELETE") {
        for (const p of b.procs.values()) p.kill();
        b.fs.remove();
        boxes.delete(id);
        res.writeHead(204).end();
        return;
      }
      if (action === "/pause") {
        if (b.state === "paused") return fail(res, 409, "sandbox is already paused");
        for (const p of b.procs.values()) p.kill();
        b.state = "paused";
        res.writeHead(204).end();
        return;
      }
      if (action === "/connect") {
        const resumed = b.state === "paused";
        b.state = "running";
        return sendJson(res, resumed ? 201 : 200, view(id, b));
      }
      return fail(res, 404, "not found");
    })().catch((e: unknown) => {
      if (res.headersSent) res.destroy();
      else fail(res, 500, e instanceof Error ? e.message : String(e));
    });
  });
  // The per-port preview host: a running desktop's WebSocket, only with the sandbox's traffic token.
  server.on("upgrade", (req: IncomingMessage, socket: Duplex) => {
    const m = /^\/preview\/(\d+)-([\w-]+)$/.exec(new URL(req.url ?? "/", "http://x").pathname);
    const b = m?.[2] ? boxes.get(m[2]) : undefined;
    const refuse = (status: string) =>
      socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    if (!m || !b) return refuse("404 Not Found");
    if (req.headers["e2b-traffic-access-token"] !== b.traffic) return refuse("403 Forbidden");
    if (m[1] !== "6080" || !b.desktop || b.state !== "running") return refuse("502 Bad Gateway");
    socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
    socket.on("data", (d: Buffer) => socket.write(d)); // an echo stands in for the desktop
    socket.on("end", () => socket.end());
    socket.on("error", () => socket.destroy());
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    creates,
    /** What started the sandbox's desktop, if anything did. */
    desktopOf: (id: string) => boxes.get(id)?.desktop,
    trafficOf: (id: string) => boxes.get(id)?.traffic,
    close: async () => {
      for (const b of boxes.values()) {
        for (const p of b.procs.values()) p.kill();
        b.fs.remove();
      }
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    },
  };
}
