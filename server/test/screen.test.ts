// The screen gateway (#167): capabilities guard the one screen WebSocket; a view never sends input; hand back ends
// control. Offline: a fake desktop WebSocket server on loopback stands in for the sandbox's.
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { type AddressInfo, connect, createServer as createTcp, type Socket, type Server as TcpServer } from "node:net";
import { test } from "node:test";
import { ControlLeases } from "../src/sandbox/desktop.ts";
import { CAPABILITY_MS, ScreenGateway, ViewFilter } from "../src/sandbox/screen.ts";

/** A client WebSocket frame, masked as browsers send them. */
function frame(payload: Buffer, opcode = 0x2): Buffer {
  const mask = Buffer.from([1, 2, 3, 4]);
  const masked = Buffer.from(payload.map((b, i) => b ^ (mask[i % 4] ?? 0)));
  return Buffer.concat([Buffer.from([0x80 | opcode, 0x80 | payload.length]), mask, masked]);
}

/** Unmasks every frame in a client stream and joins their payloads. */
function payloads(stream: Buffer): Buffer {
  const out: Buffer[] = [];
  let b = stream;
  while (b.length >= 6) {
    const len = (b[1] ?? 0) & 0x7f;
    const mask = b.subarray(2, 6);
    out.push(Buffer.from(b.subarray(6, 6 + len).map((x, i) => x ^ (mask[i % 4] ?? 0))));
    b = b.subarray(6 + len);
  }
  return Buffer.concat(out);
}

const handshake = Buffer.concat([
  Buffer.from("RFB 003.008\n"),
  Buffer.from([2]), // VNC authentication
  Buffer.alloc(16, 7), // the challenge's answer
  Buffer.from([1]), // ClientInit, shared
]);
const update = Buffer.from([3, 0, 0, 0, 0, 0, 5, 0, 3, 32]); // FramebufferUpdateRequest
const key = Buffer.from([4, 1, 0, 0, 0, 0, 0, 0x61]); // KeyEvent "a"
const pointer = Buffer.from([5, 1, 0, 10, 0, 10]); // PointerEvent, button 1
const cut = Buffer.concat([Buffer.from([6, 0, 0, 0, 0, 0, 0, 2]), Buffer.from("hi")]); // ClientCutText

test("view filter: input is dropped, the rest passes, split across frames", () => {
  const f = new ViewFilter();
  const stream = Buffer.concat([handshake, update, key, pointer, cut, update]);
  // Split mid-message, to show messages are joined across frames.
  const out = Buffer.concat([f.feed(frame(stream.subarray(0, 20))), f.feed(frame(stream.subarray(20)))]);
  assert.deepEqual(payloads(out), Buffer.concat([handshake, update, update]));
  assert.throws(() => new ViewFilter().feed(Buffer.from([0x82, 0x01, 0x41])), /unmasked/);
  const unknown = new ViewFilter();
  unknown.feed(frame(handshake));
  assert.throws(() => unknown.feed(frame(Buffer.from([99]))), /RFB message type 99/);
});

async function setup(now = { t: 0 }) {
  // The desktop: answers the upgrade, then keeps what it's sent.
  const received: Buffer[] = [];
  let requests = "";
  const sockets = new Set<Socket>();
  const desktop: TcpServer = createTcp((s) => {
    sockets.add(s);
    let head = Buffer.alloc(0);
    let upgraded = false;
    s.on("data", (chunk: Buffer) => {
      if (upgraded) return void received.push(chunk);
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf("\r\n\r\n");
      if (end < 0) return;
      requests += head.subarray(0, end).toString();
      upgraded = true;
      s.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
      const rest = head.subarray(end + 4);
      if (rest.length) received.push(rest);
    });
    s.on("error", () => {});
  });
  await new Promise<void>((r) => desktop.listen(0, "127.0.0.1", r));
  const port = (desktop.address() as AddressInfo).port;
  const leases = new ControlLeases();
  const gateway = new ScreenGateway({
    leases,
    now: () => now.t,
    desktopOf: async () => ({ port, password: "pw" }),
  });
  const http: Server = createServer((_q, res) => res.end());
  http.on("upgrade", (req, socket, head) => gateway.handleUpgrade(req, socket, head));
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  const gwPort = (http.address() as AddressInfo).port;

  /** Opens the screen socket; resolves with the socket and the status line. */
  const open = (path: string) =>
    new Promise<{ socket: Socket; status: string }>((resolve, reject) => {
      const socket = connect({ host: "127.0.0.1", port: gwPort }, () => {
        socket.write(
          `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: x\r\nSec-WebSocket-Version: 13\r\n\r\n`,
        );
      });
      socket.once("data", (d: Buffer) => resolve({ socket, status: d.toString().split("\r\n")[0] ?? "" }));
      sockets.add(socket);
      socket.on("error", reject);
    });
  const settle = () => new Promise((r) => setTimeout(r, 100));
  const close = async () => {
    for (const s of sockets) s.destroy();
    http.closeAllConnections();
    await new Promise((r) => http.close(r));
    await new Promise((r) => desktop.close(r));
  };
  return { gateway, leases, open, received, requests: () => requests, settle, close, now };
}

test("screen gateway: only a fresh, unused capability for that bot opens the socket", async () => {
  const t = await setup();
  try {
    assert.match((await t.open("/api/v1/bots/nova/screen")).status, /401/);
    assert.match((await t.open("/api/v1/bots/nova/screen?cap=nope")).status, /401/);
    assert.match((await t.open("/api/v1/bots/nova/other?cap=x")).status, /404/);
    const other = t.gateway.grant("pixel", "view");
    assert.match((await t.open(`/api/v1/bots/nova/screen?cap=${other.token}`)).status, /401/, "another bot's");

    const old = t.gateway.grant("nova", "view");
    t.now.t += CAPABILITY_MS + 1;
    assert.match((await t.open(`/api/v1/bots/nova/screen?cap=${old.token}`)).status, /401/, "expired");

    const good = t.gateway.grant("nova", "view");
    const first = await t.open(`/api/v1/bots/nova/screen?cap=${good.token}`);
    assert.match(first.status, /101/);
    assert.ok(!t.requests().includes(good.token), "the capability isn't passed on");
    first.socket.destroy();
    assert.match((await t.open(`/api/v1/bots/nova/screen?cap=${good.token}`)).status, /401/, "used once");
  } finally {
    await t.close();
  }
});

test("screen gateway: a view's input never reaches the desktop; control's does, until hand back", async () => {
  const t = await setup();
  try {
    const view = await t.open(`/api/v1/bots/nova/screen?cap=${t.gateway.grant("nova", "view").token}`);
    view.socket.write(frame(Buffer.concat([handshake, key, update, pointer])));
    await t.settle();
    assert.deepEqual(payloads(Buffer.concat(t.received)), Buffer.concat([handshake, update]));
    view.socket.destroy();
    t.received.length = 0;

    // Control needs the person to have taken control.
    const early = t.gateway.grant("nova", "control");
    assert.match((await t.open(`/api/v1/bots/nova/screen?cap=${early.token}`)).status, /401/);
    t.leases.takeControl("nova");
    const ctl = await t.open(`/api/v1/bots/nova/screen?cap=${t.gateway.grant("nova", "control").token}`);
    ctl.socket.write(frame(Buffer.concat([handshake, key, pointer])));
    await t.settle();
    assert.deepEqual(payloads(Buffer.concat(t.received)), Buffer.concat([handshake, key, pointer]));

    const closed = new Promise((r) => ctl.socket.on("close", r));
    t.leases.handBack("nova");
    await closed;
    assert.equal(t.leases.userHasControl("nova"), false);
  } finally {
    await t.close();
  }
});
