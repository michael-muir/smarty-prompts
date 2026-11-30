// How Cursor reaches the tools on the user's computer during one run (#114): an MCP server only that run can use.
// On this computer it's a loopback HTTP endpoint with a token of its own. In the bot's container, where the host's
// loopback can't be reached, it's a relay: a bridge started in the container over `exec -i` (its stdin and stdout are
// this process's end) listens on a Unix socket there, and Cursor's MCP command connects to it with the run's token.
// Either way the tools run here, in the gateway, through LocalGate. This is the MCP transport, not the gateway's API.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { sandboxLines } from "../container/sandbox.ts";
import type { SandboxRef } from "../types.ts";
import { type McpAnswer, type McpTools, mcpAnswer } from "./mcp.ts";
import { LOCAL_SERVER } from "./tools.ts";

/** An MCP server entry as ACP's session/new and session/load take it. */
export type AcpMcpServer =
  | { type: "http"; name: string; url: string; headers: { name: string; value: string }[] }
  | { name: string; command: string; args: string[]; env: { name: string; value: string }[] };

export interface McpRoute {
  server: AcpMcpServer;
  close(): void;
}

const MAX_BODY = 1024 * 1024;
const TOKEN_VAR = "SP_MCP_TOKEN";

/** Answers a message or a batch; undefined when nothing needs an answer (notifications). */
async function answer(body: unknown, tools: McpTools): Promise<McpAnswer | McpAnswer[] | undefined> {
  if (!Array.isArray(body)) return mcpAnswer(body, tools);
  const all = (await Promise.all(body.map((m) => mcpAnswer(m, tools)))).filter((a) => a !== undefined);
  return all.length ? all : undefined;
}

/** A loopback HTTP endpoint for one run. Only a request carrying the run's token is served. */
export async function httpRoute(tools: McpTools): Promise<McpRoute> {
  const token = randomBytes(32).toString("base64url");
  const expected = Buffer.from(`Bearer ${token}`);
  const server = createServer((req, res) => {
    serve(req, res).catch((err) => {
      console.error("local MCP route failed", err);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  // A call can wait minutes on the user's approval card.
  server.requestTimeout = 0;
  async function serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const auth = Buffer.from(req.headers.authorization ?? "");
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) {
      res.writeHead(401).end();
      return;
    }
    // Agents don't send Origin; a web page would.
    if (req.headers.origin !== undefined) {
      res.writeHead(403).end();
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST" }).end();
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > MAX_BODY) {
        res.writeHead(413).end();
        return;
      }
      chunks.push(chunk as Buffer);
    }
    let body: unknown;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Not JSON." } }));
      return;
    }
    const out = await answer(body, tools);
    if (out === undefined) {
      res.writeHead(202).end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(out));
  }
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const { port } = server.address() as AddressInfo;
  return {
    server: {
      type: "http",
      name: LOCAL_SERVER,
      url: `http://127.0.0.1:${port}/mcp`,
      headers: [{ name: "Authorization", value: `Bearer ${token}` }],
    },
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}

/**
 * The bridge, run in the container with its stdin and stdout piped to the gateway: it listens on a Unix socket in a
 * folder only the container's user can open, takes one client at a time that starts with the run's token, and passes
 * lines both ways. It says READY once it listens, and stops when the gateway closes its input.
 */
export const BRIDGE = String.raw`
import hmac, os, socket, sys, threading
path = sys.argv[1]
token = os.environ.pop("SP_MCP_TOKEN", "").encode()
os.makedirs(os.path.dirname(path), mode=0o700)
srv = socket.socket(socket.AF_UNIX)
srv.bind(path)
os.chmod(path, 0o600)
srv.listen(4)
out = sys.stdout.buffer
lock = threading.Lock()
current = [None]
def write(data):
    with lock:
        out.write(data if data.endswith(b"\n") else data + b"\n")
        out.flush()
write(b"READY")
def down():
    for line in sys.stdin.buffer:
        c = current[0]
        if c is not None:
            try:
                c.sendall(line)
            except OSError:
                pass
    try:
        os.unlink(path)
        os.rmdir(os.path.dirname(path))
    except OSError:
        pass
    os._exit(0)
threading.Thread(target=down, daemon=True).start()
while True:
    conn, _ = srv.accept()
    f = conn.makefile("rb")
    # A client that never says its token mustn't hold the bridge.
    conn.settimeout(5)
    try:
        said = f.readline(200).rstrip(b"\n")
    except OSError:
        said = b""
    if not token or not hmac.compare_digest(said, token):
        conn.close()
        continue
    conn.settimeout(None)
    current[0] = conn
    for line in f:
        write(line)
    current[0] = None
    conn.close()
`;

/** Cursor's MCP command in the container: connects to the bridge with the token, then passes lines both ways. */
export const CLIENT = String.raw`
import os, socket, sys, threading
s = socket.socket(socket.AF_UNIX)
s.connect(sys.argv[1])
s.sendall(os.environ.pop("SP_MCP_TOKEN", "").encode() + b"\n")
def up():
    for line in sys.stdin.buffer:
        s.sendall(line)
    try:
        s.shutdown(socket.SHUT_WR)
    except OSError:
        pass
threading.Thread(target=up, daemon=True).start()
out = sys.stdout.buffer
for line in s.makefile("rb"):
    out.write(line)
    out.flush()
`;

const READY_MS = 20_000;

/** The relay in a bot's container for one run; resolves once the bridge listens. */
export async function containerRoute(ref: SandboxRef, tools: McpTools, signal: AbortSignal): Promise<McpRoute> {
  const token = randomBytes(32).toString("hex");
  const socket = `/tmp/smartyprompts-mcp-${randomBytes(8).toString("hex")}/s`;
  const conn = sandboxLines(ref, ["python3", "-c", BRIDGE, socket], { [TOKEN_VAR]: token }, "The MCP relay");
  let closing = false;
  await new Promise<void>((resolve, reject) => {
    let ready = false;
    const fail = (why: string) => {
      if (ready) return;
      ready = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      conn.close(true);
      reject(new Error(why));
    };
    const onAbort = () => fail("Stopped.");
    const timer = setTimeout(() => fail("The relay in the bot's container didn't start."), READY_MS);
    signal.addEventListener("abort", onAbort, { once: true });
    conn.onExit((detail) => {
      if (ready) {
        if (!closing) console.warn(`local MCP relay: stopped during the run (${detail || "no reason given"})`);
        return;
      }
      fail(`The relay in the bot's container stopped: ${detail || "no reason given"}`);
    });
    conn.onLine((line) => {
      if (!ready) {
        if (line !== "READY") return;
        ready = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        resolve();
        return;
      }
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        console.warn("local MCP relay: a line that isn't JSON was ignored");
        return;
      }
      void answer(message, tools).then(
        (out) => {
          if (out !== undefined) conn.send(JSON.stringify(out));
        },
        (err) => console.error("local MCP relay failed", err),
      );
    });
  });
  return {
    server: {
      name: LOCAL_SERVER,
      command: "python3",
      args: ["-c", CLIENT, socket],
      env: [{ name: TOKEN_VAR, value: token }],
    },
    close: () => {
      closing = true;
      conn.close(true);
    },
  };
}
