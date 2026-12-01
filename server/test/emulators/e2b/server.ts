// An E2B emulator (#170): the platform routes (/sandboxes…) and envd's routes (Connect RPC and /files) the provider
// uses, with the shapes of E2B's API reference and envd's protobuf (checked 2026-12-01), over a folder per sandbox.
import type { ChildProcess } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { envelope } from "../../../src/sandbox/e2b.ts";
import { body, FakeSandbox, sendJson } from "../sandbox-kit.ts";

interface Box {
  fs: FakeSandbox;
  state: "running" | "paused";
  token: string;
  procs: Map<number, ChildProcess>;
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
  let seq = 0;
  let pidSeq = 100;
  const view = (id: string, b: Box) => ({
    templateID: "base",
    sandboxID: id,
    clientID: "emulated",
    envdVersion: "0.2.0",
    envdAccessToken: b.token,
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
        const b: Box = { fs: new FakeSandbox(HOME), state: "running", token: `tok-${seq}`, procs: new Map() };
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
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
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
