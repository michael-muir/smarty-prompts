// Browser tools (#169): the image's DevTools client against a fake DevTools server, and the server side (input checks,
// errors, the tools) over a fake provider. Offline; the client test is skipped where Python 3 isn't installed.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { CDP_SCRIPT, checkUrl, ExecPageBrowser } from "../src/sandbox/browser.ts";
import { hostFolderFiles } from "../src/sandbox/docker.ts";
import type { ExecRequest, SandboxHandle, SandboxProvider } from "../src/sandbox/types.ts";
import { browserTools } from "../src/tools/browser.ts";

const SCRIPT = join(import.meta.dirname, "..", "..", "container", "box", "cdp.py");
const python = ["python3", "python"].find(
  (p) => spawnSync(p, ["-c", "import sys; assert sys.version_info >= (3, 8)"]).status === 0,
);

/** A DevTools stand-in: one page target, answering the methods the client uses. */
async function fakeDevTools() {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const server = createServer((_req, res) => {
    const port = (server.address() as AddressInfo).port;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify([{ type: "page", id: "p1", webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/p1` }]),
    );
  });
  const sockets = new Set<Socket>();
  server.on("upgrade", (req, socket: Socket) => {
    sockets.add(socket);
    const accept = createHash("sha1")
      .update(`${String(req.headers["sec-websocket-key"])}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    let buf = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 6) {
        let len = (buf[1] ?? 0) & 0x7f;
        let at = 2;
        if (len === 126) {
          len = buf.readUInt16BE(2);
          at = 4;
        }
        if (buf.length < at + 4 + len) return;
        const mask = buf.subarray(at, at + 4);
        const payload = Buffer.from(buf.subarray(at + 4, at + 4 + len).map((b, i) => b ^ (mask[i % 4] ?? 0)));
        buf = buf.subarray(at + 4 + len);
        const msg = JSON.parse(payload.toString()) as { id: number; method: string; params: Record<string, unknown> };
        calls.push({ method: msg.method, params: msg.params });
        const expr = String(msg.params.expression ?? "");
        let result: unknown = {};
        if (msg.method === "Runtime.evaluate") {
          let value: unknown = { url: "https://example.test/next", title: "Next" };
          if (expr === "document.readyState") value = "complete";
          else if (expr.includes("elements: els")) {
            value = {
              url: "https://example.test/",
              title: "Example",
              text: "Hello",
              elements: [{ ref: 1, role: "link", name: "More" }],
            };
          } else if (expr.includes("scrollIntoView")) value = { ok: true };
          result = { result: { type: "object", value } };
        }
        const out = Buffer.from(JSON.stringify({ id: msg.id, result }));
        const head =
          out.length < 126
            ? Buffer.from([0x81, out.length])
            : Buffer.from([0x81, 126, out.length >> 8, out.length & 0xff]);
        socket.write(Buffer.concat([head, out]));
      }
    });
    socket.on("error", () => {});
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    calls,
    close: async () => {
      for (const s of sockets) s.destroy();
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    },
  };
}

function runScript(endpoint: string, req: unknown): Promise<unknown> {
  return new Promise((resolve, reject) => {
    if (!python) return reject(new Error("no python"));
    const child = spawn(python, [SCRIPT, JSON.stringify(req)], { env: { ...process.env, SMARTY_CDP: endpoint } });
    let out = "";
    child.stdout.on("data", (c: Buffer) => {
      out += c.toString();
    });
    child.on("close", () => {
      try {
        resolve(JSON.parse(out));
      } catch (err) {
        reject(err);
      }
    });
  });
}

test("cdp.py: navigate, snapshot and act over DevTools", {
  skip: !python && "Python 3 isn't installed",
  timeout: 60_000,
}, async () => {
  const dt = await fakeDevTools();
  try {
    assert.deepEqual(await runScript(dt.endpoint, { op: "navigate", url: "https://example.test/" }), {
      url: "https://example.test/next",
      title: "Next",
    });
    assert.deepEqual(dt.calls[0], { method: "Page.navigate", params: { url: "https://example.test/" } });

    const snap = (await runScript(dt.endpoint, { op: "snapshot" })) as { elements: unknown[] };
    assert.deepEqual(snap.elements, [{ ref: 1, role: "link", name: "More" }]);

    dt.calls.length = 0;
    await runScript(dt.endpoint, { op: "act", ref: 1, action: "type", text: "hi there" });
    assert.ok(dt.calls.some((c) => c.method === "Input.insertText" && c.params.text === "hi there"));
    dt.calls.length = 0;
    await runScript(dt.endpoint, { op: "act", ref: 1, action: "press", text: "Enter" });
    assert.deepEqual(
      dt.calls.filter((c) => c.method === "Input.dispatchKeyEvent").map((c) => c.params.type),
      ["keyDown", "keyUp"],
    );
    assert.deepEqual(await runScript(dt.endpoint, { op: "act", ref: 1, action: "press", text: "F13" }), {
      error: "unknown_key",
    });
    const down = (await runScript("http://127.0.0.1:1", { op: "snapshot" })) as { error: string };
    assert.equal(down.error, "failed", "no browser: one JSON error, not a crash");
  } finally {
    await dt.close();
  }
});

function fakeProvider(answer: string) {
  const ran: ExecRequest[] = [];
  const provider: SandboxProvider = {
    id: "docker",
    files: hostFolderFiles,
    ensure: () => Promise.reject(new Error("not used")),
    stop: async () => {},
    destroy: async () => {},
    async exec(_h, req, out) {
      ran.push(req);
      out.stdout(answer);
      return { exitCode: 0, timedOut: false, aborted: false };
    },
  };
  return { provider, ran };
}

const handle: SandboxHandle = { botId: "nova", provider: "docker", home: "/home/box", workspaceDir: "" };
const live = () => new AbortController().signal;
const ctx = { workspaceDir: "", signal: live() };

test("browser: only web pages open, and bad input is refused before anything runs", async () => {
  assert.equal(checkUrl("https://example.test/a?b=1"), "https://example.test/a?b=1");
  assert.equal(checkUrl("about:blank"), "about:blank");
  for (const bad of ["file:///etc/passwd", "javascript:alert(1)", "chrome://settings", "not a url"]) {
    assert.throws(() => checkUrl(bad), Error, bad);
  }
  const { provider, ran } = fakeProvider('{"url":"https://example.test/","title":"Example"}');
  const browser = new ExecPageBrowser(provider);
  await assert.rejects(browser.navigate(handle, "file:///etc/passwd", live()), /Only http and https/);
  await assert.rejects(browser.act(handle, { ref: 0, action: "click" }, live()), /ref is a number/);
  await assert.rejects(browser.act(handle, { ref: 1, action: "type" }, live()), /text is needed/);
  assert.equal(ran.length, 0);
  await browser.navigate(handle, "https://example.test/", live());
  assert.deepEqual(ran[0]?.argv, ["python3", CDP_SCRIPT, '{"op":"navigate","url":"https://example.test/"}']);
});

test("browser tools: a snapshot reads as refs; errors say what to do; acting asks first", async () => {
  const snap = fakeProvider(
    JSON.stringify({
      url: "https://example.test/",
      title: "Example",
      text: "Hello",
      elements: [{ ref: 3, role: "button", name: "Go" }],
    }),
  );
  const [navigate, snapshot, act] = browserTools(new ExecPageBrowser(snap.provider), handle);
  assert.ok(navigate && snapshot && act);
  assert.deepEqual([navigate.approval, snapshot.approval, act.approval], ["ask", "none", "ask"]);
  const r = await snapshot.run({}, ctx);
  assert.equal(r.ok, true);
  assert.match(r.output, /^Example — https:\/\/example\.test\//);
  assert.match(r.output, /\[3\] button "Go"/);

  const missing = fakeProvider('{"error":"no_ref"}');
  const [, , act2] = browserTools(new ExecPageBrowser(missing.provider), handle);
  assert.match((await act2?.run({ ref: 9, action: "click" }, ctx))?.output ?? "", /Take a snapshot first/);
  const broken = fakeProvider("Traceback: no python");
  const [, snap2] = browserTools(new ExecPageBrowser(broken.provider), handle);
  assert.match((await snap2?.run({}, ctx))?.output ?? "", /The browser isn't available/);
});
