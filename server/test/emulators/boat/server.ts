// A Boat emulator (#170): the routes of https://boat.dev/api/v1 the provider uses, with the shapes of Boat's API
// reference (checked 2026-12-01), over a temporary folder per sandbox.
import type { ChildProcess } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { body, FakeSandbox, sendJson } from "../sandbox-kit.ts";

interface Proc {
  child?: ChildProcess;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  done: boolean;
  listeners: Set<() => void>;
}

interface Box {
  fs: FakeSandbox;
  state: string;
  procs: Map<number, Proc>;
}

const err = (res: ServerResponse, status: number, code: string, message: string) =>
  sendJson(res, status, { ok: false, type: "sandbox.error", status, code, message, error: { code, message, status } });

export async function startBoatEmulator(opts: { key: string }) {
  const boxes = new Map<string, Box>();
  let seq = 0;
  let pidSeq = 0;
  const sandboxView = (id: string, b: Box) => ({ id, state: b.state, type: "default", name: id });

  const server: Server = createServer((req, res) => {
    void (async () => {
      if (req.headers.authorization !== `Bearer ${opts.key}`) return err(res, 401, "unauthorized", "Unauthorized");
      const url = new URL(req.url ?? "/", "http://x");
      const m = /^\/sandboxes(?:\/(bx_[a-z0-9]+))?(\/.*)?$/.exec(url.pathname);
      if (!m) return err(res, 404, "not_found", "Not found");
      const [, id, rest = ""] = m;
      const method = req.method ?? "GET";
      if (!id) {
        if (method !== "POST") return err(res, 404, "not_found", "Not found");
        await body(req);
        const newId = `bx_${String(++seq).padStart(8, "2")}`;
        const b: Box = { fs: new FakeSandbox("/home/user"), state: "provisioning", procs: new Map() };
        mkdirSync(b.fs.root, { recursive: true });
        boxes.set(newId, b);
        setTimeout(() => {
          if (b.state === "provisioning") b.state = "ready";
        }, 30);
        return sendJson(res, 202, {
          ok: true,
          type: "sandbox.created",
          status: "provisioning",
          ttlSeconds: null,
          sandbox: sandboxView(newId, b),
        });
      }
      const b = boxes.get(id);
      if (!b) return err(res, 404, "sandbox_not_found", "Sandbox not found");
      const live = () => b.state === "ready" || b.state === "running" || b.state === "idle";

      if (rest === "" && method === "GET")
        return sendJson(res, 200, { ok: true, type: "sandbox", sandbox: sandboxView(id, b) });
      if (rest === "" && method === "DELETE") {
        for (const p of b.procs.values()) p.child?.kill();
        b.fs.remove();
        boxes.delete(id);
        return sendJson(res, 200, { ok: true, type: "sandbox.deleted", id, status: "deleted" });
      }
      if (rest === "/stop" && method === "POST") {
        await body(req);
        for (const p of b.procs.values()) p.child?.kill();
        b.state = "archived";
        return sendJson(res, 202, { ok: true, type: "sandbox.stopping", id, status: "archiving" });
      }
      if (rest === "/resume" && method === "POST") {
        await body(req);
        b.state = "ready";
        return sendJson(res, 202, { ok: true, type: "sandbox.resuming", id, status: "resuming", sandbox: null });
      }
      if (!live()) return err(res, 409, "sandbox_not_running", "The sandbox isn't running");

      if (rest === "/commands" && method === "POST") {
        const reqBody = JSON.parse((await body(req)).toString() || "{}") as {
          command?: string;
          cwd?: string;
          env?: Record<string, string>;
          detached?: boolean;
        };
        if (!reqBody.command || reqBody.detached !== true)
          return err(res, 400, "invalid_request", "Only detached here");
        const processId = ++pidSeq;
        const p: Proc = { stdout: "", stderr: "", exitCode: null, done: false, listeners: new Set() };
        b.procs.set(processId, p);
        const notify = () => {
          for (const l of p.listeners) l();
        };
        const child = b.fs.start(reqBody.command, reqBody.cwd ?? "/home/user", reqBody.env ?? {});
        if (!child) {
          p.exitCode = 0;
          p.done = true;
        } else {
          p.child = child;
          child.stdout?.setEncoding("utf8");
          child.stderr?.setEncoding("utf8");
          child.stdout?.on("data", (c: string) => {
            p.stdout += c;
            notify();
          });
          child.stderr?.on("data", (c: string) => {
            p.stderr += c;
            notify();
          });
          child.on("close", (code) => {
            p.exitCode = code;
            p.done = true;
            notify();
          });
        }
        return sendJson(res, 200, {
          ok: true,
          type: "command.started",
          success: true,
          processId,
          pid: 1000 + processId,
          command: reqBody.command,
          startedAt: new Date(0).toISOString(),
        });
      }
      const cm = /^\/commands\/(\d+)(\/stream)?$/.exec(rest);
      if (cm) {
        const p = b.procs.get(Number(cm[1]));
        if (!p) return err(res, 404, "process_not_found", "No such process");
        if (method === "DELETE") {
          p.child?.kill("SIGKILL");
          return sendJson(res, 200, { ok: true, type: "command.stopped", success: true });
        }
        if (!cm[2]) {
          return sendJson(res, 200, {
            ok: true,
            type: "command.status",
            success: true,
            processId: Number(cm[1]),
            status: p.done ? "exited" : "running",
            running: !p.done,
            exitCode: p.exitCode,
            stdout: p.stdout,
            stderr: p.stderr,
          });
        }
        let so = Number(url.searchParams.get("stdoutOffset") ?? 0);
        let se = Number(url.searchParams.get("stderrOffset") ?? 0);
        res.writeHead(200, { "content-type": "application/x-ndjson" });
        const line = (v: unknown) => res.write(`${JSON.stringify(v)}\n`);
        line({ type: "attached", processId: Number(cm[1]), stdoutOffset: so, stderrOffset: se });
        const flush = () => {
          if (p.stdout.length > so) {
            line({ type: "stdout", data: p.stdout.slice(so), nextOffset: p.stdout.length });
            so = p.stdout.length;
          }
          if (p.stderr.length > se) {
            line({ type: "stderr", data: p.stderr.slice(se), nextOffset: p.stderr.length });
            se = p.stderr.length;
          }
          if (p.done) {
            p.listeners.delete(flush);
            line({
              type: "exit",
              status: "exited",
              exitCode: p.exitCode,
              signal: null,
              stdoutOffset: so,
              stderrOffset: se,
            });
            res.end();
          }
        };
        p.listeners.add(flush);
        res.on("close", () => p.listeners.delete(flush));
        flush();
        return;
      }
      if (rest === "/files" || rest === "/files/list") {
        const path = url.searchParams.get("path") ?? "/home/user";
        if (method === "PUT") {
          const w = JSON.parse((await body(req)).toString()) as { path: string; content: string; encoding?: string };
          const host = b.fs.host(w.path);
          if (!host) return err(res, 400, "invalid_path", "Path must be under /home/user or /tmp");
          const data = Buffer.from(w.content, w.encoding === "base64" ? "base64" : "utf8");
          mkdirSync(dirname(host), { recursive: true });
          writeFileSync(host, data);
          return sendJson(res, 200, {
            ok: true,
            type: "file.written",
            success: true,
            path: w.path,
            encoding: w.encoding ?? "utf8",
            size: data.length,
          });
        }
        const host = b.fs.host(path);
        if (!host) return err(res, 400, "invalid_path", "Path must be under /home/user or /tmp");
        try {
          if (rest === "/files") {
            const data = readFileSync(host);
            const encoding = url.searchParams.get("encoding") === "base64" ? "base64" : "utf8";
            return sendJson(res, 200, {
              ok: true,
              type: "file.read",
              success: true,
              path,
              encoding,
              size: data.length,
              content: data.toString(encoding),
            });
          }
          const files = readdirSync(host, { withFileTypes: true }).map((d) => ({
            name: d.name,
            path: `${path.replace(/\/$/, "")}/${d.name}`,
            isDir: d.isDirectory(),
            isSymlink: d.isSymbolicLink(),
            size: d.isFile() ? statSync(join(host, d.name)).size : 0,
            mode: "0644",
            modifiedAt: new Date(0).toISOString(),
          }));
          return sendJson(res, 200, { ok: true, type: "file.list", success: true, path, files, truncated: false });
        } catch {
          return err(res, 404, "file_not_found", "File not found");
        }
      }
      return err(res, 404, "not_found", "Not found");
    })().catch((e: unknown) => {
      if (res.headersSent) res.destroy();
      else err(res, 500, "internal", e instanceof Error ? e.message : String(e));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    boxes,
    close: async () => {
      for (const b of boxes.values()) {
        for (const p of b.procs.values()) p.child?.kill();
        b.fs.remove();
      }
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    },
  };
}
