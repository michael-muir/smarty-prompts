// A fake signal-cli REST API server in json-rpc mode for bridge tests (#354): about, accounts, QR link, groups,
// send, typing and attachments over HTTP, and the receive websocket the test drives. Offline.
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo, Socket } from "node:net";

export const SIGNAL_NUMBER = "+15550001111";
export const QR_PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

export interface SignalCall {
  method: string;
  path: string;
  json?: Record<string, unknown>;
}

export interface ReceiveSocket {
  path: string;
  send(payload: unknown): void;
  close(): void;
  closed: boolean;
}

export class FakeSignal {
  readonly calls: SignalCall[] = [];
  readonly sockets: ReceiveSocket[] = [];
  mode = "json-rpc";
  accounts = [SIGNAL_NUMBER];
  groups: { id: string; internal_id: string; name: string }[] = [];
  /** The next sends answer 429. */
  rateLimits = 0;
  private sent = 1_700_000_000_000;
  private waiters: ((s: ReceiveSocket) => void)[] = [];
  private readonly raw = new Set<Socket>();
  private readonly server = createServer((req, res) => {
    this.handle(req, res).catch((err: unknown) => {
      res.writeHead(500);
      res.end(String(err));
    });
  });

  async start(): Promise<void> {
    this.server.on("upgrade", (req: IncomingMessage, socket: Socket) => this.upgrade(req, socket));
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
  }

  get url(): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  nextSocket(): Promise<ReceiveSocket> {
    return new Promise((r) => this.waiters.push(r));
  }

  async close(): Promise<void> {
    for (const s of this.raw) s.destroy();
    this.server.closeAllConnections();
    await new Promise((r) => this.server.close(r));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks).toString();
    const method = req.method ?? "GET";
    const path = req.url ?? "";
    const call: SignalCall = { method, path };
    if (body) call.json = JSON.parse(body) as Record<string, unknown>;
    this.calls.push(call);
    const answer = (status: number, json?: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(json === undefined ? "" : JSON.stringify(json));
    };
    const number = encodeURIComponent(SIGNAL_NUMBER);
    if (method === "GET" && path === "/v1/about") {
      return answer(200, { versions: ["v1", "v2"], build: 2, mode: this.mode, version: "0.102" });
    }
    if (method === "GET" && path === "/v1/accounts") return answer(200, this.accounts);
    if (method === "GET" && path.startsWith("/v1/qrcodelink?")) {
      res.writeHead(200, { "content-type": "image/png" });
      res.end(Buffer.from(QR_PNG));
      return;
    }
    if (method === "GET" && path === `/v1/groups/${number}`) return answer(200, this.groups);
    if (method === "GET" && path.startsWith("/v1/attachments/")) {
      if (path.endsWith("/missing")) return answer(404, { error: "attachment not found" });
      res.writeHead(200, { "content-type": "application/octet-stream" });
      res.end(`contents of ${decodeURIComponent(path.slice("/v1/attachments/".length))}`);
      return;
    }
    if ((method === "PUT" || method === "DELETE") && path === `/v1/typing-indicator/${number}`) return answer(204);
    if (method === "POST" && path === "/v2/send") {
      if (this.rateLimits > 0) {
        this.rateLimits -= 1;
        res.writeHead(429, { "content-type": "application/json", "retry-after": "3" });
        res.end(JSON.stringify({ error: "Rate limit exceeded" }));
        return;
      }
      const recipients = call.json?.recipients;
      if (!Array.isArray(recipients) || recipients.length === 0) return answer(400, { error: "no recipients" });
      if (call.json?.number !== SIGNAL_NUMBER) return answer(400, { error: "User is not registered" });
      this.sent += 1;
      return answer(201, { timestamp: String(this.sent) });
    }
    answer(404, { error: "not found" });
  }

  private upgrade(req: IncomingMessage, socket: Socket): void {
    this.raw.add(socket);
    if (req.url !== `/v1/receive/${encodeURIComponent(SIGNAL_NUMBER)}`) {
      socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
      return;
    }
    const accept = createHash("sha1")
      .update(`${String(req.headers["sec-websocket-key"])}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    const s: ReceiveSocket = {
      path: req.url,
      closed: false,
      send: (payload) => {
        if (!s.closed) socket.write(frame(0x1, Buffer.from(JSON.stringify(payload))));
      },
      close: () => {
        if (s.closed) return;
        s.closed = true;
        const b = Buffer.alloc(2);
        b.writeUInt16BE(1000);
        socket.end(frame(0x8, b));
      },
    };
    this.sockets.push(s);
    socket.on("data", (chunk: Buffer) => {
      // Only a client close matters here: echo it, as a server does.
      if (((chunk[0] ?? 0) & 0x0f) === 0x8 && !s.closed) {
        s.closed = true;
        socket.end(frame(0x8, Buffer.from([0x03, 0xe8])));
      }
    });
    socket.on("error", () => {});
    socket.on("close", () => {
      s.closed = true;
    });
    const w = this.waiters.shift();
    if (w) w(s);
  }
}

/** An envelope as the receive websocket sends it in json-rpc mode. */
export function envelope(fields: Record<string, unknown>): unknown {
  return { envelope: { sourceDevice: 1, ...fields }, account: SIGNAL_NUMBER };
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
