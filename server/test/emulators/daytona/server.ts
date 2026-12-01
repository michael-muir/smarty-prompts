// A Daytona emulator (#170): the API routes (/api/sandbox…) and the toolbox routes (/toolbox/<id>/…) the provider
// uses, with the shapes of Daytona's OpenAPI documents (checked 2026-12-01), over a temporary folder per sandbox.
import type { ChildProcess } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { body, FakeSandbox, sendJson, shellWords } from "../sandbox-kit.ts";

interface Cmd {
  child?: ChildProcess;
  stdout: string;
  stderr: string;
  exitCode: number | null;
}

interface Box {
  fs: FakeSandbox;
  state: string;
  sessions: Map<string, Map<string, Cmd>>;
}

const HOME = "/home/daytona";
const fail = (res: ServerResponse, statusCode: number, message: string, path = "") =>
  sendJson(res, statusCode, { statusCode, message, path, timestamp: new Date(0).toISOString() });

/** `export K='v'; … cd DIR && rest`, as the provider sends it: the variables, the folder and the command. */
export function splitLine(line: string): { env: Record<string, string>; cwd: string; command: string } {
  const env: Record<string, string> = {};
  let rest = line;
  for (;;) {
    const m = /^export (\w+)=((?:'[^']*'|"[^"]*"|[^\s;])+); /.exec(rest);
    if (!m) break;
    env[m[1] ?? ""] = shellWords(m[2] ?? "").join("");
    rest = rest.slice(m[0].length);
  }
  const cd = /^cd ((?:'[^']*'|[^\s'])+) && /.exec(rest);
  if (!cd) return { env, cwd: HOME, command: rest };
  return { env, cwd: shellWords(cd[1] ?? "").join(""), command: rest.slice(cd[0].length) };
}

/** The one file of a multipart/form-data body. */
function multipartFile(req: IncomingMessage, raw: Buffer): Buffer {
  const boundary = /boundary=(?:"([^"]+)"|([^;]+))/.exec(req.headers["content-type"] ?? "");
  const b = boundary?.[1] ?? boundary?.[2];
  if (!b) throw new Error("no boundary");
  const start = raw.indexOf("\r\n\r\n") + 4;
  const end = raw.indexOf(Buffer.from(`\r\n--${b}`), start);
  return raw.subarray(start, end);
}

export async function startDaytonaEmulator(opts: { key: string }) {
  const boxes = new Map<string, Box>();
  let seq = 0;
  let cmdSeq = 0;
  let url = "";
  const view = (id: string, b: Box) => ({
    id,
    organizationId: "org-emulated",
    name: id,
    user: "daytona",
    env: {},
    labels: {},
    public: false,
    networkBlockAll: false,
    kvm: false,
    target: "us",
    cpu: 1,
    gpu: 0,
    memory: 1,
    disk: 3,
    state: b.state,
    toolboxProxyUrl: `${url}/toolbox`,
  });

  const server: Server = createServer((req, res) => {
    void (async () => {
      if (req.headers.authorization !== `Bearer ${opts.key}`) return fail(res, 401, "Unauthorized");
      const u = new URL(req.url ?? "/", "http://x");
      const method = req.method ?? "GET";
      const api = /^\/api\/sandbox(?:\/([\w-]+))?(\/start|\/stop)?$/.exec(u.pathname);
      if (api) {
        const [, id, action] = api;
        if (!id) {
          if (method !== "POST") return fail(res, 404, "Not found");
          await body(req);
          const newId = `sb-${++seq}`;
          const b: Box = { fs: new FakeSandbox(HOME), state: "creating", sessions: new Map() };
          mkdirSync(b.fs.root, { recursive: true });
          boxes.set(newId, b);
          setTimeout(() => {
            if (b.state === "creating") b.state = "started";
          }, 30);
          return sendJson(res, 200, view(newId, b));
        }
        const b = boxes.get(id);
        if (!b) return fail(res, 404, `Sandbox with ID or name ${id} not found`);
        await body(req);
        if (!action && method === "GET") return sendJson(res, 200, view(id, b));
        if (!action && method === "DELETE") {
          for (const s of b.sessions.values()) for (const c of s.values()) c.child?.kill();
          b.fs.remove();
          boxes.delete(id);
          b.state = "destroyed";
          return sendJson(res, 200, view(id, b));
        }
        if (action === "/stop") {
          for (const s of b.sessions.values()) for (const c of s.values()) c.child?.kill();
          b.state = "stopped";
          return sendJson(res, 200, view(id, b));
        }
        if (action === "/start") {
          b.state = "started";
          return sendJson(res, 200, view(id, b));
        }
        return fail(res, 404, "Not found");
      }

      const tb = /^\/toolbox\/([\w-]+)(\/.*)$/.exec(u.pathname);
      const b = tb ? boxes.get(tb[1] ?? "") : undefined;
      if (!tb || !b) return fail(res, 404, "Not found");
      if (b.state !== "started") return fail(res, 409, "Sandbox is not started");
      const rest = tb[2] ?? "";
      const raw = await body(req);

      if (rest === "/process/session" && method === "POST") {
        const { sessionId } = JSON.parse(raw.toString()) as { sessionId: string };
        if (b.sessions.has(sessionId)) return fail(res, 409, "session already exists");
        b.sessions.set(sessionId, new Map());
        res.writeHead(201).end();
        return;
      }
      const sm = /^\/process\/session\/([\w-]+)(\/exec|\/command\/([\w-]+)(\/logs)?)?$/.exec(rest);
      if (sm) {
        const session = b.sessions.get(sm[1] ?? "");
        if (!session) return fail(res, 404, "session not found");
        if (!sm[2] && method === "DELETE") {
          for (const c of session.values()) c.child?.kill("SIGKILL");
          b.sessions.delete(sm[1] ?? "");
          res.writeHead(204).end();
          return;
        }
        if (sm[2] === "/exec") {
          const { command } = JSON.parse(raw.toString()) as { command: string; runAsync?: boolean };
          const { env, cwd, command: cmdLine } = splitLine(command);
          const cmdId = `cmd-${++cmdSeq}`;
          const c: Cmd = { stdout: "", stderr: "", exitCode: null };
          session.set(cmdId, c);
          const child = b.fs.start(cmdLine, cwd, env);
          if (!child) c.exitCode = 0;
          else {
            c.child = child;
            child.stdout?.setEncoding("utf8");
            child.stderr?.setEncoding("utf8");
            child.stdout?.on("data", (d: string) => {
              c.stdout += d;
            });
            child.stderr?.on("data", (d: string) => {
              c.stderr += d;
            });
            child.on("close", (code) => {
              c.exitCode = code ?? -1;
            });
          }
          return sendJson(res, 202, { cmdId });
        }
        const c = session.get(sm[3] ?? "");
        if (!c) return fail(res, 404, "command not found");
        if (sm[4]) return sendJson(res, 200, { output: c.stdout + c.stderr, stdout: c.stdout, stderr: c.stderr });
        return sendJson(res, 200, {
          id: sm[3],
          command: "",
          ...(c.exitCode === null ? {} : { exitCode: c.exitCode }),
        });
      }
      const path = u.searchParams.get("path") ?? HOME;
      const host = b.fs.host(path);
      if (!host) return fail(res, 400, "invalid path");
      try {
        if (rest === "/files/download" && method === "GET") {
          const bytes = readFileSync(host);
          res.writeHead(200, { "content-type": "application/octet-stream" });
          res.end(bytes);
          return;
        }
        if (rest === "/files/upload-v2" && method === "POST") {
          mkdirSync(dirname(host), { recursive: true });
          writeFileSync(host, multipartFile(req, raw));
          return sendJson(res, 200, { name: path.split("/").pop(), path, type: "file" });
        }
        if (rest === "/files" && method === "GET") {
          return sendJson(
            res,
            200,
            readdirSync(host, { withFileTypes: true }).map((d) => ({
              name: d.name,
              path: `${path}/${d.name}`,
              isDir: d.isDirectory(),
              size: d.isFile() ? statSync(join(host, d.name)).size : 0,
              mode: "-rw-r--r--",
              permissions: "0644",
              owner: "daytona",
              group: "daytona",
              modTime: new Date(0).toISOString(),
              modifiedAt: new Date(0).toISOString(),
            })),
          );
        }
      } catch {
        return fail(res, 404, "file not found");
      }
      return fail(res, 404, "Not found");
    })().catch((e: unknown) => {
      if (res.headersSent) res.destroy();
      else fail(res, 500, e instanceof Error ? e.message : String(e));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    apiUrl: `${url}/api`,
    close: async () => {
      for (const b of boxes.values()) {
        for (const s of b.sessions.values()) for (const c of s.values()) c.child?.kill();
        b.fs.remove();
      }
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    },
  };
}
