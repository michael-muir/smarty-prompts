// A fake Discord for bridge tests (#324): the REST calls the adapter makes and a gateway websocket the test drives.
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo, Socket } from "node:net";

export const DISCORD_TOKEN = "discord-token-Zz81-secret";

/** Channels `GET /channels/:id` knows (#356): in a server, in a server the bot can't see, a DM and a group DM. */
const CHANNELS: Record<string, Record<string, unknown>> = {
  "100": { id: "100", type: 0, name: "general", guild_id: "g1" },
  "101": { id: "101", type: 0, name: "random", guild_id: "g1" },
  "102": { id: "102", type: 0, name: "hidden", guild_id: "g2" },
  "200": { id: "200", type: 1, recipients: [{ id: "7", username: "ana", global_name: "Ana" }] },
  "300": {
    id: "300",
    type: 3,
    name: null,
    recipients: [
      { id: "7", username: "ana" },
      { id: "8", username: "bo" },
    ],
  },
};
const GUILDS: Record<string, string> = { g1: "Acme" };

export interface RestCall {
  method: string;
  path: string;
  json?: Record<string, unknown>;
  files?: { field: string; name: string; size: number }[];
}

/** One gateway connection as the fake sees it. */
export interface GatewaySocket {
  path: string;
  /** Payloads the adapter sent, parsed. */
  received: { op: number; d: unknown }[];
  send(payload: unknown): void;
  /** Sends a close frame with `code` and ends the socket. */
  close(code: number): void;
  closed: boolean;
}

export class FakeDiscord {
  readonly calls: RestCall[] = [];
  readonly sockets: GatewaySocket[] = [];
  heartbeatInterval = 41_250;
  /** When false, heartbeats go unanswered (a zombie connection). */
  ackHeartbeats = true;
  /** The next REST calls answer 429 with this many seconds. */
  rateLimits: number[] = [];
  /** When set, message calls say their bucket is empty for this many seconds. */
  bucketResetAfter: number | undefined;
  private seq = 0;
  private count = 0;
  private waiters: ((s: GatewaySocket) => void)[] = [];
  private readonly server = createServer((req, res) => {
    this.handle(req, res).catch((err: unknown) => {
      res.writeHead(500);
      res.end(String(err));
    });
  });
  private readonly raw = new Set<Socket>();

  async start(): Promise<void> {
    this.server.on("upgrade", (req: IncomingMessage, socket: Socket) => this.upgrade(req, socket));
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
  }

  get base(): string {
    return `127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  get api(): string {
    return `http://${this.base}/api/v10`;
  }

  nextSocket(): Promise<GatewaySocket> {
    return new Promise((r) => this.waiters.push(r));
  }

  /** Sends a dispatch event with the next sequence number. */
  dispatch(s: GatewaySocket, t: string, d: unknown): void {
    this.seq += 1;
    s.send({ op: 0, t, s: this.seq, d });
  }

  async close(): Promise<void> {
    for (const s of this.raw) s.destroy();
    this.server.closeAllConnections();
    await new Promise((r) => this.server.close(r));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    const path = (req.url ?? "").replace(/^\/api\/v10/, "");
    const method = req.method ?? "GET";
    const call: RestCall = { method, path };
    const type = req.headers["content-type"] ?? "";
    if (type.startsWith("application/json")) call.json = JSON.parse(body.toString()) as Record<string, unknown>;
    else if (type.startsWith("multipart/form-data")) {
      const form = await new Response(body, { headers: { "content-type": type } }).formData();
      call.files = [];
      for (const [field, v] of form.entries()) {
        if (field === "payload_json") call.json = JSON.parse(String(v)) as Record<string, unknown>;
        else if (v instanceof Blob) call.files.push({ field, name: (v as File).name, size: v.size });
      }
    }
    this.calls.push(call);
    const answer = (status: number, json?: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(json === undefined ? "" : JSON.stringify(json));
    };
    // The CDN: signed addresses, no token.
    if (method === "GET" && path.startsWith("/attachments/")) {
      res.writeHead(req.headers.authorization === undefined ? 200 : 400);
      res.end(`contents of ${path}`);
      return;
    }
    if (req.headers.authorization !== `Bot ${DISCORD_TOKEN}`) return answer(401, { message: "401: Unauthorized" });
    const limit = this.rateLimits.shift();
    if (limit !== undefined) return answer(429, { message: "You are being rate limited.", retry_after: limit });
    if (method === "GET" && path === "/users/@me") return answer(200, { id: "999", username: "smarty" });
    if (method === "GET" && path === "/gateway/bot") return answer(200, { url: `ws://${this.base}/gw` });
    if (path.startsWith("/interactions/")) return answer(204);
    const bucket: Record<string, string> =
      this.bucketResetAfter === undefined
        ? { "x-ratelimit-remaining": "4", "x-ratelimit-reset-after": "1" }
        : { "x-ratelimit-remaining": "0", "x-ratelimit-reset-after": String(this.bucketResetAfter) };
    if (path.startsWith("/channels/missing")) return answer(404, { message: "Unknown Channel" });
    if (method === "GET") {
      const channel = /^\/channels\/([^/]+)$/.exec(path)?.[1];
      if (channel !== undefined) {
        if (channel === "forbidden") return answer(403, { message: "Missing Access" });
        const found = CHANNELS[channel];
        return found ? answer(200, found, bucket) : answer(404, { message: "Unknown Channel" });
      }
      const guild = /^\/guilds\/([^/]+)$/.exec(path)?.[1];
      if (guild !== undefined) {
        const name = GUILDS[guild];
        return name ? answer(200, { id: guild, name }, bucket) : answer(403, { message: "Missing Access" });
      }
    }
    if (method === "POST" && /^\/channels\/[^/]+\/messages$/.test(path)) {
      this.count += 1;
      return answer(200, { id: `m${this.count}` }, bucket);
    }
    if (method === "PATCH" && /^\/channels\/[^/]+\/messages\/[^/]+$/.test(path)) return answer(200, {}, bucket);
    answer(404, { message: "Not found" });
  }

  private upgrade(req: IncomingMessage, socket: Socket): void {
    this.raw.add(socket);
    const accept = createHash("sha1")
      .update(`${String(req.headers["sec-websocket-key"])}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    const g: GatewaySocket = {
      path: req.url ?? "",
      received: [],
      closed: false,
      send: (payload) => {
        if (!g.closed) socket.write(frame(0x1, Buffer.from(JSON.stringify(payload))));
      },
      close: (code) => {
        if (g.closed) return;
        g.closed = true;
        const b = Buffer.alloc(2);
        b.writeUInt16BE(code);
        socket.end(frame(0x8, b));
      },
    };
    this.sockets.push(g);
    let buf = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        const f = readFrame(buf);
        if (!f) return;
        buf = buf.subarray(f.length);
        if (f.opcode === 0x8) {
          // Echo the close, as a server does.
          if (!g.closed) {
            g.closed = true;
            socket.end(frame(0x8, f.payload.subarray(0, 2)));
          }
          return;
        }
        if (f.opcode !== 0x1) continue;
        const msg = JSON.parse(f.payload.toString()) as { op: number; d: unknown };
        g.received.push(msg);
        if (msg.op === 1 && this.ackHeartbeats) g.send({ op: 11 });
        if (msg.op === 2) {
          this.dispatch(g, "READY", {
            user: { id: "999", username: "smarty" },
            session_id: "sess-1",
            resume_gateway_url: `ws://${this.base}/resume`,
          });
        }
        if (msg.op === 6) this.dispatch(g, "RESUMED", {});
      }
    });
    socket.on("error", () => {});
    socket.on("close", () => {
      g.closed = true;
    });
    g.send({ op: 10, d: { heartbeat_interval: this.heartbeatInterval } });
    const w = this.waiters.shift();
    if (w) w(g);
  }
}

function frame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  let head: Buffer;
  if (len < 126) head = Buffer.from([0x80 | opcode, len]);
  else if (len < 65536) head = Buffer.from([0x80 | opcode, 126, len >> 8, len & 0xff]);
  else {
    head = Buffer.alloc(10);
    head[0] = 0x80 | opcode;
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([head, payload]);
}

/** One masked client frame from the start of `buf`, or undefined until it has all arrived. */
function readFrame(buf: Buffer): { opcode: number; payload: Buffer; length: number } | undefined {
  if (buf.length < 2) return undefined;
  const opcode = (buf[0] ?? 0) & 0x0f;
  let len = (buf[1] ?? 0) & 0x7f;
  let at = 2;
  if (len === 126) {
    if (buf.length < 4) return undefined;
    len = buf.readUInt16BE(2);
    at = 4;
  } else if (len === 127) {
    if (buf.length < 10) return undefined;
    len = Number(buf.readBigUInt64BE(2));
    at = 10;
  }
  if (buf.length < at + 4 + len) return undefined;
  const mask = buf.subarray(at, at + 4);
  const payload = Buffer.from(buf.subarray(at + 4, at + 4 + len).map((b, i) => b ^ (mask[i % 4] ?? 0)));
  return { opcode, payload, length: at + 4 + len };
}
