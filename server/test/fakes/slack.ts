// A fake Slack for bridge tests (#322): the Web API over HTTP and a Socket Mode websocket, on 127.0.0.1. Offline.
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";

export const BOT_TOKEN = "xoxb-fake-Bq81-secret";
export const APP_TOKEN = "xapp-fake-Zt55-secret";

/** The conversations `conversations.info` knows (#356): a channel, a private one, a DM and a group DM. */
const CHANNELS: Record<string, Record<string, unknown>> = {
  C1: { id: "C1", name: "general", is_channel: true },
  G1: { id: "G1", name: "secret-plans", is_group: true, is_private: true },
  D1: { id: "D1", is_im: true, user: "U1" },
  D2: { id: "D2", is_im: true, user: "U2" },
  M1: { id: "M1", name: "mpdm-ana--bo-1", is_mpim: true },
};
const USERS: Record<string, Record<string, unknown>> = {
  U1: { id: "U1", name: "ana", real_name: "Ana Lopez", profile: { display_name: "Ana", real_name: "Ana Lopez" } },
  U2: { id: "U2", name: "bo", real_name: "Bo Chen", profile: { display_name: "", real_name: "Bo Chen" } },
};

export interface SlackCall {
  method: string;
  token: string;
  params: Record<string, string>;
}

/** A text frame, unmasked, as a server sends it. */
function frame(text: string, opcode = 0x1): Buffer {
  const data = Buffer.from(text);
  const head =
    data.length < 126
      ? Buffer.from([0x80 | opcode, data.length])
      : Buffer.from([0x80 | opcode, 126, data.length >> 8, data.length & 0xff]);
  return Buffer.concat([head, data]);
}

/** Reads the masked frames a client sends; returns the texts, the opcodes and what's left over. */
function readFrames(buf: Buffer): { frames: { opcode: number; text: string }[]; rest: Buffer } {
  const frames: { opcode: number; text: string }[] = [];
  let at = 0;
  while (buf.length - at >= 2) {
    const opcode = (buf[at] ?? 0) & 0x0f;
    let len = (buf[at + 1] ?? 0) & 0x7f;
    let head = 2;
    if (len === 126) {
      if (buf.length - at < 4) break;
      len = buf.readUInt16BE(at + 2);
      head = 4;
    } else if (len === 127) {
      if (buf.length - at < 10) break;
      len = Number(buf.readBigUInt64BE(at + 2));
      head = 10;
    }
    if (buf.length - at < head + 4 + len) break;
    const mask = buf.subarray(at + head, at + head + 4);
    const data = Buffer.from(buf.subarray(at + head + 4, at + head + 4 + len));
    for (let i = 0; i < data.length; i++) data[i] = (data[i] ?? 0) ^ (mask[i % 4] ?? 0);
    frames.push({ opcode, text: data.toString() });
    at += head + 4 + len;
  }
  return { frames, rest: buf.subarray(at) };
}

export interface FakeSlack {
  apiBase: string;
  calls: SlackCall[];
  /** Envelope ids the client acknowledged, in order. */
  acks: string[];
  /** Bytes uploaded to the upload address, by file id. */
  uploads: Map<string, Buffer>;
  /** How many sockets have been opened. */
  sockets(): number;
  /** Waits for socket number `n` (1-based) to open, then says hello on it. */
  socketOpened(n: number): Promise<void>;
  /** Sends a frame to the newest socket. */
  push(frame: Record<string, unknown>): void;
  /** Waits until the newest socket closes. */
  closed(): Promise<void>;
  /** Drops the newest socket without a close frame. */
  drop(): void;
  /** The next calls of `method` answer HTTP 429 with this Retry-After (seconds), once each. */
  rateLimit(method: string, seconds: number, times?: number): void;
  /** The next calls of `method` answer `{ok: false, error}`. */
  failWith(method: string, error: string, times?: number): void;
  close(): Promise<void>;
}

export async function startFakeSlack(): Promise<FakeSlack> {
  const calls: SlackCall[] = [];
  const acks: string[] = [];
  const uploads = new Map<string, Buffer>();
  const limited = new Map<string, number[]>();
  const failures = new Map<string, string[]>();
  const sockets: Duplex[] = [];
  const openWaiters: { n: number; resolve: () => void }[] = [];
  const closeWaiters: (() => void)[] = [];
  let posted = 0;
  let files = 0;
  let url = "";

  const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(JSON.stringify(body));
  };

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const path = new URL(req.url ?? "/", "http://x").pathname;
      const body = Buffer.concat(chunks);
      const upload = /^\/upload\/(\w+)$/.exec(path);
      if (upload?.[1]) {
        uploads.set(upload[1], body);
        res.writeHead(200);
        return res.end("OK");
      }
      const download = /^\/download\/(\w+)$/.exec(path);
      if (download?.[1]) {
        const ok = req.headers.authorization === `Bearer ${BOT_TOKEN}`;
        res.writeHead(ok ? 200 : 403);
        return res.end(ok ? `contents of ${download[1]}` : "");
      }
      const method = path.replace(/^\/api\//, "");
      const token = (req.headers.authorization ?? "").replace(/^Bearer /, "");
      const params = Object.fromEntries(new URLSearchParams(body.toString()));
      calls.push({ method, token, params });
      const wait = limited.get(method)?.shift();
      if (wait !== undefined) return json(res, 429, { ok: false, error: "ratelimited" }, { "retry-after": `${wait}` });
      const failure = failures.get(method)?.shift();
      if (failure !== undefined) return json(res, 200, { ok: false, error: failure });
      const appMethod = method === "apps.connections.open";
      if (token !== (appMethod ? APP_TOKEN : BOT_TOKEN)) return json(res, 200, { ok: false, error: "invalid_auth" });
      switch (method) {
        case "auth.test":
          return json(res, 200, { ok: true, user: "smarty", user_id: "UBOT", team: "Acme" });
        case "apps.connections.open":
          return json(res, 200, { ok: true, url: `${url.replace(/^http/, "ws")}/socket` });
        case "chat.postMessage":
          posted += 1;
          return json(res, 200, { ok: true, channel: params.channel, ts: `1700000000.00000${posted}` });
        case "chat.update":
          return json(res, 200, { ok: true, channel: params.channel, ts: params.ts });
        case "files.getUploadURLExternal":
          files += 1;
          return json(res, 200, { ok: true, upload_url: `${url}/upload/F${files}`, file_id: `F${files}` });
        case "files.info":
          return json(res, 200, {
            ok: true,
            file: { id: params.file, url_private_download: `${url}/download/${params.file}` },
          });
        case "files.completeUploadExternal":
          return json(res, 200, { ok: true });
        case "conversations.info": {
          const channel = CHANNELS[params.channel ?? ""];
          return json(res, 200, channel ? { ok: true, channel } : { ok: false, error: "channel_not_found" });
        }
        case "users.info": {
          const user = USERS[params.user ?? ""];
          return json(res, 200, user ? { ok: true, user } : { ok: false, error: "user_not_found" });
        }
        default:
          return json(res, 200, { ok: false, error: "unknown_method" });
      }
    });
  });

  server.on("upgrade", (req: IncomingMessage, socket: Duplex) => {
    const key = req.headers["sec-websocket-key"];
    if (typeof key !== "string") return socket.destroy();
    const accept = createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    sockets.push(socket);
    let pending: Buffer = Buffer.alloc(0);
    socket.on("data", (d: Buffer) => {
      const { frames, rest } = readFrames(Buffer.concat([pending, d]));
      pending = rest;
      for (const f of frames) {
        if (f.opcode === 0x8) {
          socket.end(frame("", 0x8));
          continue;
        }
        if (f.opcode !== 0x1) continue;
        try {
          const msg = JSON.parse(f.text) as { envelope_id?: unknown };
          if (typeof msg.envelope_id === "string") acks.push(msg.envelope_id);
        } catch {
          // Not JSON: the client is wrong, and the test will see no ack.
        }
      }
    });
    socket.on("error", () => socket.destroy());
    socket.on("close", () => {
      for (const w of closeWaiters.splice(0)) w();
    });
    for (const w of openWaiters.filter((o) => o.n <= sockets.length)) {
      openWaiters.splice(openWaiters.indexOf(w), 1);
      w.resolve();
    }
  });

  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const newest = (): Duplex => {
    const s = sockets.at(-1);
    if (!s) throw new Error("No Slack socket is open");
    return s;
  };

  return {
    apiBase: `${url}/api`,
    calls,
    acks,
    uploads,
    sockets: () => sockets.length,
    socketOpened: async (n) => {
      if (sockets.length < n) await new Promise<void>((resolve) => openWaiters.push({ n, resolve }));
      const s = sockets[n - 1];
      if (s) s.write(frame(JSON.stringify({ type: "hello", num_connections: 1 })));
    },
    push: (f) => newest().write(frame(JSON.stringify(f))),
    closed: () => {
      const s = newest();
      return s.destroyed || s.closed ? Promise.resolve() : new Promise<void>((r) => closeWaiters.push(r));
    },
    drop: () => newest().destroy(),
    rateLimit: (method, seconds, times = 1) => limited.set(method, Array(times).fill(seconds)),
    failWith: (method, error, times = 1) => failures.set(method, Array(times).fill(error)),
    close: async () => {
      for (const s of sockets) s.destroy();
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    },
  };
}
