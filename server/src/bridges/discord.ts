// The Discord bridge (#324): gateway v10 over Node's WebSocket for events (heartbeat, identify, resume) and REST for
// posting, editing and answering button presses. No listening port, no SDK.
import { readFile, stat } from "node:fs/promises";
import type {
  Bridge,
  BridgeEvent,
  BridgeFile,
  BridgeLimits,
  ChatInfo,
  MessageRef,
  OutButton,
  OutMessage,
} from "../types.ts";
import { type AdapterFactory, type BridgeAdapter, BridgeAuthError, BridgeError, RetryAfterError } from "./adapter.ts";
import { sleep } from "./backoff.ts";
import { fromApp, toMarkup } from "./markup.ts";

export const DISCORD_API = "https://discord.com/api/v10";

/** Guilds, guild messages, direct messages and message content (a privileged intent the bot owner turns on). */
export const DISCORD_INTENTS = (1 << 0) | (1 << 9) | (1 << 12) | (1 << 15);

/** Discord's own limits: 2,000 characters a message, 10 MB a file for bots in an unboosted server. */
export const DISCORD_LIMITS: BridgeLimits = {
  textLength: 2000,
  editIntervalMs: 1500,
  canEdit: true,
  fileBytes: 10 * 1024 * 1024,
};

const USER_AGENT = "DiscordBot (https://discord.com/developers/docs, 1.0)";

// Gateway opcodes.
const OP = { dispatch: 0, heartbeat: 1, identify: 2, resume: 6, reconnect: 7, invalidSession: 9, hello: 10, ack: 11 };

// Close codes after which a new session (not a resume) is needed.
const NEW_SESSION_CODES = new Set([4007, 4009]);
// Close codes that won't go away by reconnecting as-is: told to the person in plain words.
const CLOSE_MESSAGES: Record<number, string> = {
  4010: "Discord refused the shard setup.",
  4011: "The bot is in too many servers for one connection.",
  4012: "Discord refused the gateway version.",
  4013: "Discord refused the gateway intents.",
  4014: "Turn on the Message Content intent for the bot in the Discord Developer Portal.",
};

export interface DiscordOptions {
  /** The REST base, `https://discord.com/api/v10` by default; tests point it at a fake. */
  api?: string;
  /** 0 ≤ n < 1, for the first heartbeat's jitter; Math.random by default. */
  random?: () => number;
}

export function discordFactory(opts: DiscordOptions = {}): AdapterFactory {
  const api = opts.api ?? DISCORD_API;
  return {
    kind: "discord",
    secretNames: ["botToken"],
    async check(secrets, signal) {
      const me = await rest(api, secrets.botToken ?? "", "GET", "/users/@me", undefined, signal);
      return { account: accountName(me) };
    },
    create(_bridge: Bridge, secrets) {
      return new DiscordAdapter(api, secrets.botToken ?? "", opts.random ?? Math.random);
    },
  };
}

interface Session {
  id: string;
  resumeUrl: string;
}

export class DiscordAdapter implements BridgeAdapter {
  readonly limits = DISCORD_LIMITS;
  // Kept between connects so the next one resumes and Discord replays what was missed.
  private session: Session | undefined;
  private seq: number | null = null;
  private selfId = "";
  // Per route: no call before this time, from the X-RateLimit headers of the last answer.
  private readonly buckets = new Map<string, number>();
  // Attachment id → its CDN address, from the messages seen, so `download` can fetch it (newest few hundred kept).
  private readonly attachments = new Map<string, string>();
  // Server id → its name, for chat names (#356); a few servers at most, so never trimmed.
  private readonly guilds = new Map<string, string>();

  private readonly api: string;
  private readonly token: string;
  private readonly random: () => number;

  constructor(api: string, token: string, random: () => number) {
    this.api = api;
    this.token = token;
    this.random = random;
  }

  async connect(signal: AbortSignal, onEvent: (event: BridgeEvent) => void): Promise<void> {
    if (signal.aborted) return;
    const resuming = this.session;
    let url: string;
    if (resuming) url = resuming.resumeUrl;
    else {
      const info = await rest(this.api, this.token, "GET", "/gateway/bot", undefined, signal);
      url = isRecord(info) && typeof info.url === "string" ? info.url : "wss://gateway.discord.gg";
    }
    const ws = new WebSocket(`${url.replace(/\/$/, "")}/?v=10&encoding=json`);
    return new Promise<void>((resolve, reject) => {
      let heartbeat: ReturnType<typeof setInterval> | undefined;
      let firstBeat: ReturnType<typeof setTimeout> | undefined;
      let acked = true;
      let settled = false;
      const finish = (err?: unknown) => {
        if (settled) return;
        settled = true;
        clearInterval(heartbeat);
        clearTimeout(firstBeat);
        signal.removeEventListener("abort", onAbort);
        if (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN) {
          // A close other than 1000 keeps the session resumable.
          ws.close(this.session ? 4000 : 1000);
        }
        if (err === undefined) resolve();
        else reject(err);
      };
      const onAbort = () => {
        this.session = undefined;
        finish();
      };
      signal.addEventListener("abort", onAbort, { once: true });
      const send = (payload: unknown) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload));
      };
      const beat = () => {
        if (!acked) {
          // No ack since the last beat: the connection is dead even if the socket isn't closed yet.
          finish();
          return;
        }
        acked = false;
        send({ op: OP.heartbeat, d: this.seq });
      };
      ws.addEventListener("message", (ev: MessageEvent) => {
        let msg: unknown;
        try {
          msg = JSON.parse(String(ev.data));
        } catch (err) {
          console.warn("Discord sent a gateway message that isn't JSON:", err);
          return;
        }
        if (!isRecord(msg)) return;
        if (typeof msg.s === "number") this.seq = msg.s;
        switch (msg.op) {
          case OP.hello: {
            const d = isRecord(msg.d) ? msg.d : {};
            const interval = typeof d.heartbeat_interval === "number" ? d.heartbeat_interval : 41_250;
            firstBeat = setTimeout(() => {
              beat();
              heartbeat = setInterval(beat, interval);
            }, interval * this.random());
            if (resuming) {
              send({ op: OP.resume, d: { token: this.token, session_id: resuming.id, seq: this.seq } });
            } else {
              send({
                op: OP.identify,
                d: {
                  token: this.token,
                  intents: DISCORD_INTENTS,
                  properties: { os: process.platform, browser: "smarty-prompts", device: "smarty-prompts" },
                },
              });
            }
            return;
          }
          case OP.ack:
            acked = true;
            return;
          case OP.heartbeat:
            send({ op: OP.heartbeat, d: this.seq });
            return;
          case OP.reconnect:
            // Discord asks to come back: resume on the next connect.
            finish();
            return;
          case OP.invalidSession:
            if (msg.d !== true) {
              this.session = undefined;
              this.seq = null;
            }
            finish();
            return;
          case OP.dispatch:
            this.dispatch(String(msg.t), msg.d, onEvent, signal);
            return;
        }
      });
      ws.addEventListener("close", (ev: CloseEvent) => {
        if (ev.code === 4004) {
          this.session = undefined;
          finish(new BridgeAuthError("Discord refused the bot token."));
          return;
        }
        if (NEW_SESSION_CODES.has(ev.code)) {
          this.session = undefined;
          this.seq = null;
        }
        const message = CLOSE_MESSAGES[ev.code];
        finish(message ? new BridgeError(message) : undefined);
      });
      ws.addEventListener("error", () => {
        // A "close" follows with the code; this only covers a socket that never opened.
        if (ws.readyState !== WebSocket.OPEN) finish(new Error("Couldn't open the Discord gateway."));
      });
    });
  }

  private dispatch(type: string, d: unknown, onEvent: (event: BridgeEvent) => void, signal: AbortSignal): void {
    if (!isRecord(d)) return;
    if (type === "READY") {
      const user = isRecord(d.user) ? d.user : {};
      this.selfId = String(user.id ?? "");
      if (typeof d.session_id === "string" && typeof d.resume_gateway_url === "string") {
        this.session = { id: d.session_id, resumeUrl: d.resume_gateway_url };
      }
      onEvent({ kind: "ready" });
      return;
    }
    if (type === "RESUMED") {
      onEvent({ kind: "ready" });
      return;
    }
    if (type === "INTERACTION_CREATE") {
      const press = toButton(d);
      if (!press) return;
      // Discord needs an answer within 3 s; "deferred update" just acknowledges, the core edits the message later.
      rest(this.api, this.token, "POST", `/interactions/${d.id}/${d.token}/callback`, { type: 6 }, signal).catch(
        (err: unknown) => console.warn("Couldn't acknowledge a Discord button press:", errorText(err)),
      );
      onEvent(press);
      return;
    }
    if (type === "MESSAGE_CREATE" && Array.isArray(d.attachments)) {
      for (const a of d.attachments.filter(isRecord)) {
        if (typeof a.url === "string") this.attachments.set(String(a.id), a.url);
      }
      for (const old of this.attachments.keys()) {
        if (this.attachments.size <= 500) break;
        this.attachments.delete(old);
      }
    }
    const event = toInbound(type, d, this.selfId);
    if (event) onEvent(event);
  }

  async send(chatId: string, message: OutMessage, signal: AbortSignal): Promise<MessageRef> {
    // In Discord a thread is a channel of its own.
    const channel = message.replyThread ?? chatId;
    const path = `/channels/${channel}/messages`;
    const payload: Record<string, unknown> = { ...toPayload(message) };
    let body: unknown = payload;
    if (message.files?.length) {
      const form = new FormData();
      payload.attachments = message.files.map((f, i) => ({ id: i, filename: f.name }));
      form.append("payload_json", JSON.stringify(payload));
      for (const [i, f] of message.files.entries()) {
        const size = (await stat(f.path)).size;
        if (size > this.limits.fileBytes) throw new BridgeError(`${f.name} is larger than Discord allows (10 MB).`);
        form.append(`files[${i}]`, new Blob([await readFile(f.path)]), f.name);
      }
      body = form;
    }
    const posted = await this.call("POST", path, body, signal, `POST ${path}`);
    if (!isRecord(posted) || typeof posted.id !== "string") throw new BridgeError("Discord didn't say what it posted.");
    return { chatId: channel, id: posted.id };
  }

  async edit(ref: MessageRef, message: OutMessage, signal: AbortSignal): Promise<void> {
    await this.call(
      "PATCH",
      `/channels/${ref.chatId}/messages/${ref.id}`,
      toPayload(message),
      signal,
      `PATCH /channels/${ref.chatId}/messages/:id`,
    );
  }

  /** Fetches a file someone sent from Discord's CDN. The address is signed, so the token isn't sent with it. */
  async download(file: BridgeFile, signal: AbortSignal): Promise<Uint8Array> {
    const url = this.attachments.get(file.id);
    if (!url) throw new BridgeError(`Discord's address for ${file.name} is no longer known. Send it again.`);
    const res = await fetch(url, { headers: { "user-agent": USER_AGENT }, signal });
    if (res.status === 429) throw new RetryAfterError(1000, "Discord asked to slow down.");
    if (!res.ok) throw new BridgeError(`Discord didn't hand over ${file.name} (${res.status}).`);
    return new Uint8Array(await res.arrayBuffer());
  }

  /**
   * A chat's name (#356): `#channel (Server)`, a DM's person, or a group DM's name or people. A lookup never stops
   * the bridge: a refused token becomes a plain error, so the core keeps the ID and asks again later.
   */
  async chatInfo(chatId: string, signal: AbortSignal): Promise<ChatInfo> {
    try {
      const channel = await this.call("GET", `/channels/${chatId}`, undefined, signal, "GET /channels/:id");
      if (!isRecord(channel)) return {};
      const name = typeof channel.name === "string" && channel.name !== "" ? channel.name : undefined;
      const people = Array.isArray(channel.recipients)
        ? channel.recipients.map(personName).filter((n) => n !== "")
        : [];
      // 1 is a DM, 3 a group DM; everything else lives in a server.
      if (channel.type === 1 || channel.type === 3) {
        const who = name ?? people.join(", ");
        return who ? { name: who } : {};
      }
      if (!name) return {};
      const guildId = typeof channel.guild_id === "string" ? channel.guild_id : undefined;
      const server = guildId ? await this.guildName(guildId, signal) : undefined;
      return { name: server ? `#${name} (${server})` : `#${name}` };
    } catch (err) {
      if (err instanceof BridgeAuthError) throw new BridgeError(`${err.message} No name for ${chatId}.`);
      throw err;
    }
  }

  /** A server's name, asked once per adapter; a failure leaves it out rather than failing the channel's name. */
  private async guildName(id: string, signal: AbortSignal): Promise<string | undefined> {
    const known = this.guilds.get(id);
    if (known !== undefined) return known;
    try {
      const guild = await this.call("GET", `/guilds/${id}`, undefined, signal, "GET /guilds/:id");
      const name = isRecord(guild) && typeof guild.name === "string" ? guild.name : "";
      if (name) this.guilds.set(id, name);
      return name || undefined;
    } catch (err) {
      if (signal.aborted) throw err;
      console.warn(`Discord didn't name server ${id}: ${errorText(err)}`);
      return undefined;
    }
  }

  /** A REST call that first waits out its route's bucket, then notes what the answer says about the next one. */
  private async call(method: string, path: string, body: unknown, signal: AbortSignal, route: string) {
    const wait = (this.buckets.get(route) ?? 0) - Date.now();
    if (wait > 0) await sleep(wait, signal);
    return rest(this.api, this.token, method, path, body, signal, (remaining, resetAfterMs) => {
      if (remaining === 0) this.buckets.set(route, Date.now() + resetAfterMs);
      else this.buckets.delete(route);
    });
  }
}

/** One Discord REST call, its errors mapped to the core's: 401 refused, 429 retry-after, others in plain words. */
async function rest(
  api: string,
  token: string,
  method: string,
  path: string,
  body: unknown,
  signal: AbortSignal,
  onBucket?: (remaining: number, resetAfterMs: number) => void,
): Promise<unknown> {
  const headers: Record<string, string> = { authorization: `Bot ${token}`, "user-agent": USER_AGENT };
  let payload: BodyInit | undefined;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${api}${path}`, { method, headers, body: payload, signal });
  const remaining = res.headers.get("x-ratelimit-remaining");
  const resetAfter = res.headers.get("x-ratelimit-reset-after");
  if (onBucket && remaining !== null && resetAfter !== null) {
    onBucket(Number(remaining), Math.ceil(Number(resetAfter) * 1000));
  }
  const text = await res.text();
  let json: unknown;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  if (res.status === 429) {
    const seconds = isRecord(json) && typeof json.retry_after === "number" ? json.retry_after : undefined;
    const header = Number(res.headers.get("retry-after"));
    const ms = seconds !== undefined ? seconds * 1000 : Number.isFinite(header) ? header * 1000 : 1000;
    throw new RetryAfterError(Math.ceil(ms), "Discord asked to slow down.");
  }
  if (res.status === 401) throw new BridgeAuthError("Discord refused the bot token.");
  if (res.status === 403) throw new BridgeError("The bot isn't allowed to do that here. Check its permissions.");
  if (res.status === 404) throw new BridgeError("Discord couldn't find that channel or message.");
  if (!res.ok) {
    const why = isRecord(json) && typeof json.message === "string" ? `: ${json.message}` : ".";
    throw new BridgeError(`Discord refused the request (${res.status})${why}`);
  }
  return json;
}

/** A gateway dispatch as a bridge event; the bot's own messages and anything else are left out. */
export function toInbound(type: string, d: Record<string, unknown>, selfId: string): BridgeEvent | undefined {
  const author = isRecord(d.author) ? d.author : undefined;
  const chatId = String(d.channel_id ?? "");
  if (!chatId || typeof d.id !== "string") return undefined;
  if (type === "MESSAGE_CREATE") {
    if (!author || String(author.id) === selfId) return undefined;
    const files: BridgeFile[] = Array.isArray(d.attachments)
      ? d.attachments.filter(isRecord).map((a) => ({
          id: String(a.id),
          name: String(a.filename ?? "file"),
          size: Number(a.size ?? 0),
          ...(typeof a.content_type === "string" ? { contentType: a.content_type } : {}),
        }))
      : [];
    return {
      kind: "message",
      id: d.id,
      chatId,
      userId: String(author.id),
      userName: String(author.global_name ?? author.username ?? ""),
      text: fromApp("discord", mentionsToNames(String(d.content ?? ""), d.mentions)),
      ...(files.length ? { files } : {}),
      at: time(d.timestamp),
    };
  }
  if (type === "MESSAGE_UPDATE") {
    // Discord also sends updates for embeds unfurling; only a real edit carries `edited_timestamp`.
    if (!author || String(author.id) === selfId || typeof d.edited_timestamp !== "string") return undefined;
    if (typeof d.content !== "string") return undefined;
    return {
      kind: "edit",
      id: `${d.id}@${d.edited_timestamp}`,
      messageId: d.id,
      chatId,
      userId: String(author.id),
      text: fromApp("discord", mentionsToNames(d.content, d.mentions)),
      at: time(d.edited_timestamp),
    };
  }
  if (type === "MESSAGE_DELETE") {
    return { kind: "delete", id: `${d.id}@deleted`, messageId: d.id, chatId, at: Date.now() };
  }
  return undefined;
}

/** A button press (a message component interaction) as a bridge event. */
export function toButton(d: Record<string, unknown>): BridgeEvent | undefined {
  if (d.type !== 3 || typeof d.id !== "string") return undefined;
  const data = isRecord(d.data) ? d.data : {};
  const member = isRecord(d.member) ? d.member : {};
  const user = isRecord(member.user) ? member.user : isRecord(d.user) ? d.user : undefined;
  const chatId = String(d.channel_id ?? "");
  if (!user || !chatId || typeof data.custom_id !== "string") return undefined;
  const message = isRecord(d.message) && typeof d.message.id === "string" ? { chatId, id: d.message.id } : undefined;
  return {
    kind: "button",
    id: d.id,
    chatId,
    userId: String(user.id),
    payload: data.custom_id,
    ...(message ? { message } : {}),
    at: Date.now(),
  };
}

/** The JSON body for a post or edit: text, buttons as components (rows of five), and no pings from bot text. */
export function toPayload(message: OutMessage): Record<string, unknown> {
  return {
    content: toMarkup("discord", message.text),
    components: toComponents(message.buttons ?? []),
    // A model's reply must never ping @everyone or a role.
    allowed_mentions: { parse: [] },
  };
}

function toComponents(buttons: readonly OutButton[]): unknown[] {
  const rows: unknown[] = [];
  // Discord allows five rows of five buttons.
  for (let i = 0; i < Math.min(buttons.length, 25); i += 5) {
    rows.push({
      type: 1,
      components: buttons.slice(i, i + 5).map((b) => ({
        type: 2,
        style: b.style === "primary" ? 1 : b.style === "danger" ? 4 : 2,
        label: b.label.slice(0, 80),
        custom_id: b.payload.slice(0, 100),
      })),
    });
  }
  return rows;
}

/** `<@123>` mentions as `@Name`, so the core can match bots named in the text. */
function mentionsToNames(text: string, mentions: unknown): string {
  const names = new Map<string, string>();
  if (Array.isArray(mentions)) {
    for (const m of mentions.filter(isRecord)) names.set(String(m.id), String(m.global_name ?? m.username ?? m.id));
  }
  return text.replace(/<@!?(\d+)>/g, (all, id: string) => {
    const name = names.get(id);
    return name ? `@${name}` : all;
  });
}

function accountName(me: unknown): string {
  if (!isRecord(me) || typeof me.username !== "string") return "Discord bot";
  return me.discriminator && me.discriminator !== "0" ? `@${me.username}#${me.discriminator}` : `@${me.username}`;
}

function time(v: unknown): number {
  const t = typeof v === "string" ? Date.parse(v) : Number.NaN;
  return Number.isFinite(t) ? t : Date.now();
}

/** A person's shown name: their display name, else their username; empty when there's neither. */
function personName(user: unknown): string {
  if (!isRecord(user)) return "";
  if (typeof user.global_name === "string" && user.global_name !== "") return user.global_name;
  return typeof user.username === "string" ? user.username : "";
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
