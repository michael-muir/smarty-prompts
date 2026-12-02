// The E2B desktop (#170), offline: private sandboxes, the desktop started once with its password only in the
// environment, and the live view through the screen gateway to the emulator's token-protected preview host.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { ControlLeases } from "../src/sandbox/desktop.ts";
import { E2bBackend } from "../src/sandbox/e2b.ts";
import { NO_DESKTOP, RemoteSandboxProvider, SandboxIds } from "../src/sandbox/remote.ts";
import { ScreenGateway } from "../src/sandbox/screen.ts";
import { startE2bEmulator } from "./emulators/e2b/server.ts";

const KEY = "e2b_desktop_key_555";
const emu = await startE2bEmulator({ key: KEY });
const data = mkdtempSync(join(tmpdir(), "sandbox-e2b-desktop-"));
after(async () => {
  await emu.close();
  rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const backend = new E2bBackend({
  apiKey: () => KEY,
  apiUrl: emu.url,
  envdUrl: emu.url,
  previewUrl: (port, id) => `${emu.url}/preview/${port}-${id}`,
});
const ids = new SandboxIds(data);
const provider = new RemoteSandboxProvider(backend, ids);
const signal = () => AbortSignal.timeout(20_000);

/** The console's output while `run` runs. */
async function captured(run: () => Promise<void>): Promise<string> {
  const lines: string[] = [];
  const saved = { log: console.log, warn: console.warn, error: console.error };
  const keep = (...args: unknown[]) => lines.push(args.map(String).join(" "));
  console.log = keep;
  console.warn = keep;
  console.error = keep;
  try {
    await run();
  } finally {
    Object.assign(console, saved);
  }
  return lines.join("\n");
}

test("e2b desktop: sandboxes are private; the desktop starts once, its password only in the environment", async () => {
  assert.ok(provider.desktop && provider.pageBrowser, "E2B has the shared desktop and browser");
  const h = await provider.ensure("ada", signal());
  assert.deepEqual((emu.creates.at(-1) as { network?: unknown }).network, {
    allowPublicTraffic: false,
    exposeLocalhostPorts: false,
  });
  const sid = ids.get("e2b", "ada") ?? "";
  const first = await provider.desktop.liveSession(h, signal());
  const started = emu.desktopOf(sid);
  assert.ok(started && "url" in first);
  assert.equal(started.envs.VNC_PASSWORD, first.password);
  assert.ok(!started.line.includes(first.password), "never on the command line");
  assert.equal(first.url, `${emu.url}/preview/6080-${sid}`);
  assert.deepEqual(first.headers, { "e2b-traffic-access-token": emu.trafficOf(sid) });

  const again = await provider.desktop.liveSession(h, signal());
  assert.equal(again.password, first.password, "a running desktop isn't started again");
});

test("e2b desktop: live view through the screen gateway, the token only on the upstream request", async () => {
  const h = await provider.ensure("bea", signal());
  const sid = ids.get("e2b", "bea") ?? "";
  const token = emu.trafficOf(sid) ?? "missing";
  const desktop = provider.desktop;
  assert.ok(desktop);
  const leases = new ControlLeases();
  const screen = new ScreenGateway({ leases, desktopOf: (_bot, s) => desktop.liveSession(h, s) });
  const server = createServer((_req, res) => res.writeHead(404).end());
  server.on("upgrade", (req, socket, head) => screen.handleUpgrade(req, socket, head));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  try {
    const logs = await captured(async () => {
      leases.takeControl("bea");
      const { token: cap } = await screen.session("bea", "control", signal());
      const sock = connect({ host: "127.0.0.1", port });
      const got: Buffer[] = [];
      sock.on("data", (d: Buffer) => got.push(d));
      sock.write(
        `GET /api/v1/bots/bea/screen?cap=${cap} HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: x\r\nSec-WebSocket-Version: 13\r\n\r\n`,
      );
      const until = Date.now() + 5000;
      while (!Buffer.concat(got).toString().includes("101 Switching") && Date.now() < until) {
        await new Promise((r) => setTimeout(r, 10));
      }
      sock.write("ping-through");
      while (!Buffer.concat(got).toString().includes("ping-through") && Date.now() < until) {
        await new Promise((r) => setTimeout(r, 10));
      }
      const text = Buffer.concat(got).toString();
      sock.destroy();
      assert.match(text, /101 Switching Protocols/);
      assert.match(text, /ping-through/, "the emulator's desktop echoes through the gateway");
      assert.ok(!text.includes(token), "the token never comes back to the viewer");
    });
    assert.ok(!logs.includes(token), "the token is never logged");

    // Without the token, the preview host refuses.
    const bare = await new Promise<string>((done) => {
      const s = connect({ host: "127.0.0.1", port: Number(new URL(emu.url).port) });
      let answer = "";
      s.on("data", (d: Buffer) => {
        answer += d.toString();
      });
      s.on("close", () => done(answer));
      s.write(
        `GET /preview/6080-${sid} HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: x\r\nSec-WebSocket-Version: 13\r\n\r\n`,
      );
    });
    assert.match(bare, /^HTTP\/1\.1 403/);
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});

test("e2b desktop: a sandbox without the desktop template says so plainly", async () => {
  // A backend whose sandboxes run something else: its start line isn't the built-in one, so box-desktop is missing.
  const plain = new RemoteSandboxProvider(
    {
      id: "e2b",
      home: "/home/user",
      create: async () => "x1",
      wake: async () => "ok",
      stop: async () => {},
      destroy: async () => {},
      run: async (_id, command) => (command.includes("box-desktop") ? 127 : 1),
      read: async () => new Uint8Array(),
      write: async () => {},
      list: async () => [],
      preview: () => ({ url: "https://6080-x1.e2b.app", headers: {} }),
    },
    new SandboxIds(mkdtempSync(join(data, "plain-"))),
  );
  const h = await plain.ensure("cal", signal());
  await assert.rejects(
    plain.desktop?.liveSession(h, signal()) ?? Promise.reject(new Error("none")),
    (err: Error) => err.message === NO_DESKTOP,
  );
});
