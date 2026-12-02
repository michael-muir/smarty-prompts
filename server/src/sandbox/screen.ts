// The screen gateway (#167, FR-SB-5, NFR-SEC-5): one WebSocket path, /api/v1/bots/<id>/screen?cap=<token>, proxied to
// the sandbox's desktop on 127.0.0.1. A capability is short-lived, single-use and either view or control; a view
// socket's input (keys, pointer, clipboard) never reaches the desktop.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { connect, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { connect as tlsConnect } from "node:tls";
import type { ControlLeases } from "./desktop.ts";
import type { DesktopEndpoint } from "./types.ts";

export type ScreenCapability = "view" | "control";

/** How long a capability may wait to be used. */
export const CAPABILITY_MS = 60_000;
const PATH = /^\/api\/v1\/bots\/([a-z0-9-]+)\/screen$/;

interface Grant {
  botId: string;
  kind: ScreenCapability;
  hash: Buffer;
  expiresAt: number;
}

export interface ScreenGatewayDeps {
  leases: ControlLeases;
  /** Wakes the bot's computer and says where its desktop's WebSocket is: on this host, or a cloud sandbox's URL. */
  desktopOf(botId: string, signal: AbortSignal): Promise<DesktopEndpoint>;
  now?: () => number;
}

const sha = (token: string) => createHash("sha256").update(token).digest();

export class ScreenGateway {
  private readonly deps: ScreenGatewayDeps;
  private readonly now: () => number;
  private grants: Grant[] = [];
  /** Open sockets per bot, by kind, so hand back can close control ones. */
  private readonly open = new Map<string, Set<{ kind: ScreenCapability; close(): void }>>();

  constructor(deps: ScreenGatewayDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    deps.leases.onHandBack((botId) => this.revoke(botId, "control"));
  }

  /** A new capability. Only the token's hash is kept. */
  grant(botId: string, kind: ScreenCapability): { token: string; expiresAt: number } {
    const token = randomBytes(32).toString("base64url");
    const expiresAt = this.now() + CAPABILITY_MS;
    this.prune();
    this.grants.push({ botId, kind, hash: sha(token), expiresAt });
    return { token, expiresAt };
  }

  /**
   * Wakes the bot's computer and grants a capability for it, with the desktop's VNC password (the viewer answers the
   * desktop's own sign-in; the capability is what lets it through the gateway).
   */
  async session(
    botId: string,
    kind: ScreenCapability,
    signal: AbortSignal,
  ): Promise<{ token: string; expiresAt: number; password: string }> {
    const { password } = await this.deps.desktopOf(botId, signal);
    return { ...this.grant(botId, kind), password };
  }

  /** Uses a capability: its kind, or undefined when it's wrong, expired, for another bot or already used. */
  take(botId: string, token: string): ScreenCapability | undefined {
    this.prune();
    const hash = sha(token);
    const i = this.grants.findIndex((g) => g.botId === botId && timingSafeEqual(g.hash, hash));
    if (i < 0) return undefined;
    const [g] = this.grants.splice(i, 1);
    // A control capability is only good while the person still has control.
    if (g?.kind === "control" && !this.deps.leases.userHasControl(botId)) return undefined;
    return g?.kind;
  }

  /** Revokes a bot's unused capabilities and closes its open sockets (all, or one kind). */
  revoke(botId: string, kind?: ScreenCapability): void {
    this.grants = this.grants.filter((g) => g.botId !== botId || (kind !== undefined && g.kind !== kind));
    for (const s of [...(this.open.get(botId) ?? [])]) if (!kind || s.kind === kind) s.close();
  }

  private prune(): void {
    const now = this.now();
    this.grants = this.grants.filter((g) => g.expiresAt > now);
  }

  /**
   * The server's `upgrade` event, after its host and origin rules. Anything not ours, or without a good capability,
   * is answered and closed.
   */
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const deny = (status: number, why: string) => {
      socket.end(`HTTP/1.1 ${status} ${why}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    };
    const url = new URL(req.url ?? "/", "http://localhost");
    const botId = PATH.exec(url.pathname)?.[1];
    if (!botId) {
      deny(404, "Not Found");
      return;
    }
    const kind = this.take(botId, url.searchParams.get("cap") ?? "");
    if (!kind) {
      deny(401, "Unauthorized");
      return;
    }

    const ctl = new AbortController();
    socket.on("error", () => ctl.abort());
    socket.on("close", () => ctl.abort());
    this.deps
      .desktopOf(botId, ctl.signal)
      .then((ep) => {
        if (ctl.signal.aborted) return;
        if ("port" in ep) {
          this.pipe(botId, kind, req, socket, head, connect({ host: "127.0.0.1", port: ep.port }), {
            host: "127.0.0.1",
            path: "/",
            headers: {},
          });
          return;
        }
        // A cloud desktop (#170): TLS to the vendor's per-port host, with its headers (the traffic token) added here
        // and nowhere else. Plain TCP only for an http: url, which only the emulator gives.
        const u = new URL(ep.url);
        const secure = u.protocol === "https:";
        const port = Number(u.port || (secure ? 443 : 80));
        const upstream = secure
          ? tlsConnect({ host: u.hostname, port, servername: u.hostname })
          : connect({ host: u.hostname, port });
        this.pipe(botId, kind, req, socket, head, upstream, {
          host: u.host,
          path: `${u.pathname}${u.search}`,
          headers: ep.headers,
        });
      })
      .catch((err: unknown) => {
        console.warn(`Couldn't open ${botId}'s screen:`, err instanceof Error ? err.message : err);
        if (!ctl.signal.aborted) deny(502, "Bad Gateway");
      });
  }

  private pipe(
    botId: string,
    kind: ScreenCapability,
    req: IncomingMessage,
    client: Duplex,
    head: Buffer,
    upstream: Socket,
    to: { host: string; path: string; headers: Readonly<Record<string, string>> },
  ): void {
    const entry = {
      kind,
      close: () => {
        client.destroy();
        upstream.destroy();
      },
    };
    let set = this.open.get(botId);
    if (!set) {
      set = new Set();
      this.open.set(botId, set);
    }
    set.add(entry);
    const done = () => {
      entry.close();
      set?.delete(entry);
      if (set?.size === 0) this.open.delete(botId);
    };
    client.on("close", done);
    upstream.on("close", done);
    // An upgraded socket is half-open: one side ending must end both, or neither ever closes.
    client.on("end", done);
    upstream.on("end", done);
    client.on("error", done);
    upstream.on("error", done);

    // The same upgrade request, minus our capability, to the desktop's own WebSocket server.
    const lines = [`GET ${to.path} HTTP/1.1`];
    const added = new Set(Object.keys(to.headers).map((k) => k.toLowerCase()));
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const name = req.rawHeaders[i] ?? "";
      if (/^(host|origin|authorization|cookie)$/i.test(name) || added.has(name.toLowerCase())) continue;
      lines.push(`${name}: ${req.rawHeaders[i + 1] ?? ""}`);
    }
    lines.push(`Host: ${to.host}`);
    for (const [name, value] of Object.entries(to.headers)) {
      if (/[\r\n]/.test(name) || /[\r\n]/.test(value)) continue; // never a header that splits the request
      lines.push(`${name}: ${value}`);
    }
    upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
    upstream.pipe(client);
    if (kind === "control") {
      if (head.length) upstream.write(head);
      client.pipe(upstream);
      return;
    }
    const filter = new ViewFilter();
    const feed = (chunk: Buffer) => {
      try {
        const out = filter.feed(chunk);
        if (out.length) upstream.write(out);
      } catch (err) {
        console.warn(`Closed a view of ${botId}'s screen:`, err instanceof Error ? err.message : err);
        done();
      }
    };
    if (head.length) feed(head);
    client.on("data", feed);
  }
}

/** One masked binary WebSocket frame from a client, with a zero mask. */
function clientFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  const header =
    len < 126
      ? Buffer.from([0x80 | opcode, 0x80 | len])
      : len < 65536
        ? Buffer.from([0x80 | opcode, 0x80 | 126, len >> 8, len & 0xff])
        : Buffer.concat([Buffer.from([0x80 | opcode, 0x80 | 127]), u64(len)]);
  return Buffer.concat([header, Buffer.alloc(4), payload]);
}

function u64(n: number): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt(n));
  return b;
}

const MAX_FRAME = 1 << 20;

/** A clipboard message's size, refused when it's larger than any frame may be. */
function cutText(len: number): number {
  if (len > MAX_FRAME) throw new Error("a clipboard message too large");
  return 8 + len;
}

/**
 * Reads a client's WebSocket frames and the RFB messages in them, and passes on all but input: KeyEvent, PointerEvent,
 * ClientCutText and SetDesktopSize are dropped. A message it doesn't know closes the view (throws).
 */
export class ViewFilter {
  private frames = Buffer.alloc(0);
  private rfb = Buffer.alloc(0);
  private stage: "version" | "security" | "auth" | "init" | "messages" = "version";

  feed(chunk: Buffer): Buffer {
    this.frames = Buffer.concat([this.frames, chunk]);
    const out: Buffer[] = [];
    for (;;) {
      const f = this.nextFrame();
      if (!f) break;
      if (f.opcode === 0x1 || f.opcode === 0x2 || f.opcode === 0x0) {
        this.rfb = Buffer.concat([this.rfb, f.payload]);
        const allowed = this.messages();
        if (allowed.length) out.push(clientFrame(0x2, allowed));
      } else if (f.opcode >= 0x8) {
        out.push(clientFrame(f.opcode, f.payload)); // close, ping, pong
      } else throw new Error(`unknown WebSocket opcode ${f.opcode}`);
    }
    return Buffer.concat(out);
  }

  private nextFrame(): { opcode: number; payload: Buffer } | undefined {
    const b = this.frames;
    if (b.length < 2) return undefined;
    const opcode = (b[0] ?? 0) & 0x0f;
    const masked = ((b[1] ?? 0) & 0x80) !== 0;
    if (!masked) throw new Error("an unmasked client frame");
    let len = (b[1] ?? 0) & 0x7f;
    let at = 2;
    if (len === 126) {
      if (b.length < 4) return undefined;
      len = b.readUInt16BE(2);
      at = 4;
    } else if (len === 127) {
      if (b.length < 10) return undefined;
      const big = b.readBigUInt64BE(2);
      if (big > BigInt(MAX_FRAME)) throw new Error("a frame too large");
      len = Number(big);
      at = 10;
    }
    if (len > MAX_FRAME) throw new Error("a frame too large");
    if (b.length < at + 4 + len) return undefined;
    const mask = b.subarray(at, at + 4);
    const payload = Buffer.from(b.subarray(at + 4, at + 4 + len));
    for (let i = 0; i < payload.length; i++) payload[i] = (payload[i] ?? 0) ^ (mask[i % 4] ?? 0);
    this.frames = b.subarray(at + 4 + len);
    return { opcode, payload };
  }

  /** Takes whole RFB messages off the buffer; returns the bytes allowed through. */
  private messages(): Buffer {
    const out: Buffer[] = [];
    for (;;) {
      const size = this.nextSize();
      if (size === undefined || this.rfb.length < size.bytes) break;
      const msg = this.rfb.subarray(0, size.bytes);
      this.rfb = this.rfb.subarray(size.bytes);
      if (size.pass) out.push(Buffer.from(msg));
    }
    return Buffer.concat(out);
  }

  /** The size of the next message, and whether a viewer may send it; undefined until enough has arrived to tell. */
  private nextSize(): { bytes: number; pass: boolean } | undefined {
    const b = this.rfb;
    switch (this.stage) {
      case "version":
        if (b.length < 12) return undefined;
        this.stage = "security";
        return { bytes: 12, pass: true };
      case "security": {
        if (b.length < 1) return undefined;
        const type = b[0];
        if (type === 2) this.stage = "auth";
        else if (type === 1) this.stage = "init";
        else throw new Error(`security type ${String(type)}`);
        return { bytes: 1, pass: true };
      }
      case "auth":
        if (b.length < 16) return undefined;
        this.stage = "init";
        return { bytes: 16, pass: true };
      case "init":
        if (b.length < 1) return undefined;
        this.stage = "messages";
        return { bytes: 1, pass: true };
      case "messages": {
        if (b.length < 1) return undefined;
        const type = b[0];
        switch (type) {
          case 0:
            return { bytes: 20, pass: true }; // SetPixelFormat
          case 2:
            return b.length < 4 ? undefined : { bytes: 4 + 4 * b.readUInt16BE(2), pass: true }; // SetEncodings
          case 3:
            return { bytes: 10, pass: true }; // FramebufferUpdateRequest
          case 4:
            return { bytes: 8, pass: false }; // KeyEvent
          case 5:
            return { bytes: 6, pass: false }; // PointerEvent
          case 6:
            return b.length < 8 ? undefined : { bytes: cutText(b.readUInt32BE(4)), pass: false }; // ClientCutText
          case 150:
            return { bytes: 10, pass: true }; // EnableContinuousUpdates
          case 248:
            return b.length < 9 ? undefined : { bytes: 9 + (b[8] ?? 0), pass: true }; // ClientFence
          case 251:
            return b.length < 8 ? undefined : { bytes: 8 + 16 * (b[6] ?? 0), pass: false }; // SetDesktopSize
          default:
            throw new Error(`RFB message type ${String(type)}`);
        }
      }
    }
  }
}
