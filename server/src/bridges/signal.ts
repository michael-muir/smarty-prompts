// The Signal bridge (#354): a phone number linked to a signal-cli REST API server in json-rpc mode, receiving on its
// websocket and sending through REST. Signal has no bot API, so no buttons and no edits; approvals go by text.
import { readFile, stat } from "node:fs/promises";
import { isIP } from "node:net";
import type {
  Bridge,
  BridgeEvent,
  BridgeField,
  BridgeFile,
  BridgeLimits,
  ChatInfo,
  MessageRef,
  OutMessage,
} from "../types.ts";
import { type AdapterFactory, type BridgeAdapter, BridgeAuthError, BridgeError, RetryAfterError } from "./adapter.ts";

/** The compose service's address (#355): reachable only on the compose network. */
export const SIGNAL_DEFAULT_URL = "http://signal-cli:8080";

/** Signal itself takes long messages, but 2,000 characters keeps each one readable on a phone (FR-MSG2-5). */
export const SIGNAL_LIMITS: BridgeLimits = {
  textLength: 2_000,
  editIntervalMs: 0,
  canEdit: false,
  // Signal's own cap is 100 MB; attachments go base64 inside one JSON body, so stay well under it.
  fileBytes: 50 * 1024 * 1024,
  buttons: 0,
};

/** Signal shows "typing…" for about 15 s; refresh it before then, and stop after a while if no reply came. */
export const TYPING_REFRESH_MS = 10_000;
export const TYPING_MAX_MS = 120_000;

/** The value of `allowRemote` that lets a server URL off this machine or the compose network be used. */
const REMOTE_OK = "yes";

export const SIGNAL_FIELDS: readonly BridgeField[] = [
  {
    name: "serverUrl",
    label: "Server URL",
    secret: false,
    required: false,
    default: SIGNAL_DEFAULT_URL,
    hint: "The signal-cli REST server, in json-rpc mode. The compose service is http://signal-cli:8080.",
  },
  {
    name: "number",
    label: "Phone number",
    secret: false,
    required: true,
    hint: "The linked number, with country code: +15551234567.",
  },
  {
    name: "allowRemote",
    label: "I've secured this server",
    secret: false,
    required: false,
    hint: 'The server has no password. Type "yes" only if it sits behind your own auth or a private network.',
  },
];

export interface SignalOptions {
  fetch?: typeof fetch;
  /** For tests: the typing indicator's timings. */
  typingRefreshMs?: number;
  typingMaxMs?: number;
}

export interface SignalConfig {
  serverUrl: string;
  number: string;
}

/** The Signal factory, plus the QR code step Settings uses to link a number (FR-MSG2-5, FR-MSG2-8). */
export interface SignalFactory extends AdapterFactory {
  /** A PNG QR code to scan in Signal › Settings › Linked devices; the number then shows up in `/v1/accounts`. */
  linkQr(config: Readonly<Record<string, string>>, signal: AbortSignal, deviceName?: string): Promise<Uint8Array>;
}

type Json = Record<string, unknown>;
const rec = (v: unknown): Json => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);

export function signalFactory(opts: SignalOptions = {}): SignalFactory {
  const doFetch = opts.fetch ?? fetch;
  return {
    kind: "signal",
    secretNames: [],
    fields: SIGNAL_FIELDS,
    async check(_secrets, signal, config = {}) {
      const c = signalConfig(config);
      const about = rec(await call(doFetch, c.serverUrl, "GET", "/v1/about", undefined, signal));
      if (about.mode !== "json-rpc") {
        throw new BridgeError("The Signal server must run in json-rpc mode. Set MODE=json-rpc and restart it.");
      }
      const accounts = await call(doFetch, c.serverUrl, "GET", "/v1/accounts", undefined, signal);
      if (!Array.isArray(accounts) || !accounts.includes(c.number)) {
        throw new BridgeAuthError(
          `${c.number} isn't linked to this Signal server yet. Link it with the QR code first.`,
        );
      }
      return { account: c.number };
    },
    create(bridge: Bridge) {
      return new SignalAdapter(bridge, doFetch, opts);
    },
    async linkQr(config, signal, deviceName = "SmartyPrompts") {
      const base = serverUrl(config);
      const query = new URLSearchParams({ device_name: deviceName });
      const res = await doFetch(`${base}/v1/qrcodelink?${query}`, { signal });
      if (!res.ok) throw await failure(res);
      return new Uint8Array(await res.arrayBuffer());
    },
  };
}

/**
 * The server URL from a bridge's settings, refused when the server would be reachable by others. The REST server has
 * no auth: anyone who reaches it can read and send as the linked number (FR-MSG2-5).
 */
export function serverUrl(config: Readonly<Record<string, string>>): string {
  const raw = (config.serverUrl ?? "").trim() || SIGNAL_DEFAULT_URL;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BridgeError("The Signal server URL isn't a valid address.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new BridgeError("The Signal server URL must start with http:// or https://.");
  }
  if (!isPrivateHost(url.hostname) && (config.allowRemote ?? "").trim().toLowerCase() !== REMOTE_OK) {
    throw new BridgeError(
      "The Signal server has no password, so only this machine or a compose service name is allowed. Secure it, then confirm in the bridge's settings.",
    );
  }
  return url.href.replace(/\/+$/, "");
}

/** Loopback, or a single-label name like a compose service ("signal-cli"). */
export function isPrivateHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (isIP(host) === 4) return host.startsWith("127.");
  if (isIP(host) === 6) return host === "::1";
  return host !== "" && !host.includes(".");
}

export function signalConfig(config: Readonly<Record<string, string>>): SignalConfig {
  const number = (config.number ?? "").replace(/[\s()-]/g, "");
  if (!/^\+[1-9]\d{5,14}$/.test(number)) {
    throw new BridgeError("Enter the phone number with its country code, like +15551234567.");
  }
  return { serverUrl: serverUrl(config), number };
}

export class SignalAdapter implements BridgeAdapter {
  readonly limits = SIGNAL_LIMITS;
  private readonly bridge: Bridge;
  private readonly fetch: typeof fetch;
  private readonly refreshMs: number;
  private readonly maxMs: number;
  // Chat → its typing indicator's refresh timer, while a reply is being worked on.
  private readonly typing = new Map<string, { timer: ReturnType<typeof setInterval>; until: number }>();
  // The live connection's signal, so typing calls stop with it.
  private connected: AbortSignal | undefined;

  constructor(bridge: Bridge, doFetch: typeof fetch, opts: SignalOptions) {
    this.bridge = bridge;
    this.fetch = doFetch;
    this.refreshMs = opts.typingRefreshMs ?? TYPING_REFRESH_MS;
    this.maxMs = opts.typingMaxMs ?? TYPING_MAX_MS;
  }

  private get config(): SignalConfig {
    return signalConfig(this.bridge.config ?? {});
  }

  async connect(signal: AbortSignal, onEvent: (event: BridgeEvent) => void): Promise<void> {
    if (signal.aborted) return;
    const { serverUrl: base, number } = this.config;
    const ws = new WebSocket(`${base.replace(/^http/, "ws")}/v1/receive/${encodeURIComponent(number)}`);
    this.connected = signal;
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let opened = false;
      const finish = (err?: unknown) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        this.stopAllTyping();
        if (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN) ws.close(1000);
        if (err === undefined) resolve();
        else reject(err);
      };
      const onAbort = () => finish();
      signal.addEventListener("abort", onAbort, { once: true });
      ws.addEventListener("open", () => {
        opened = true;
        onEvent({ kind: "ready" });
      });
      ws.addEventListener("message", (ev: MessageEvent) => {
        let msg: unknown;
        try {
          msg = JSON.parse(String(ev.data));
        } catch (err) {
          console.warn("The Signal server sent a message that isn't JSON:", err);
          return;
        }
        const event = toInbound(msg, number);
        if (!event) return;
        if (event.kind === "message" && this.bridge.allow.includes(event.userId)) this.startTyping(event.chatId);
        onEvent(event);
      });
      ws.addEventListener("close", () => {
        finish(opened ? undefined : new BridgeError("Couldn't reach the Signal server. Is it running?"));
      });
      ws.addEventListener("error", () => {
        // A "close" follows; this only covers a socket that never opened.
        if (!opened) finish(new BridgeError("Couldn't reach the Signal server. Is it running?"));
      });
    });
  }

  async send(chatId: string, message: OutMessage, signal: AbortSignal): Promise<MessageRef> {
    const { serverUrl: base, number } = this.config;
    const attachments: string[] = [];
    for (const f of message.files ?? []) {
      const size = (await stat(f.path)).size;
      if (size > this.limits.fileBytes) throw new BridgeError(`${f.name} is larger than the bridge sends (50 MB).`);
      const data = (await readFile(f.path)).toString("base64");
      attachments.push(`data:${contentType(f.name)};filename=${f.name.replace(/[;,]/g, "_")};base64,${data}`);
    }
    this.stopTyping(chatId);
    const body: Json = { number, recipients: [chatId], message: message.text, text_mode: "normal" };
    if (attachments.length) body.base64_attachments = attachments;
    const sent = rec(await call(this.fetch, base, "POST", "/v2/send", body, signal));
    const ts = str(sent.timestamp) ?? (typeof sent.timestamp === "number" ? String(sent.timestamp) : undefined);
    if (!ts) throw new BridgeError("The Signal server didn't say what it sent.");
    return { chatId, id: `${number}:${ts}` };
  }

  /** Signal messages can be edited by people, but the bridge posts each reply once, when it's done. */
  async edit(): Promise<void> {
    throw new BridgeError("Signal replies can't be edited by the bridge.");
  }

  async download(file: BridgeFile, signal: AbortSignal): Promise<Uint8Array> {
    const res = await this.fetch(`${this.config.serverUrl}/v1/attachments/${encodeURIComponent(file.id)}`, {
      signal,
    });
    if (!res.ok) throw await failure(res);
    return new Uint8Array(await res.arrayBuffer());
  }

  /** A group's name from the server; a direct chat's name comes with its messages. */
  async chatInfo(chatId: string, signal: AbortSignal): Promise<ChatInfo> {
    if (!chatId.startsWith("group.")) return {};
    const { serverUrl: base, number } = this.config;
    const groups = await call(this.fetch, base, "GET", `/v1/groups/${encodeURIComponent(number)}`, undefined, signal);
    const group = (Array.isArray(groups) ? groups : []).map(rec).find((g) => g.id === chatId);
    if (!group) throw new BridgeError("The linked number isn't in that Signal group.");
    const name = str(group.name);
    return name ? { name } : {};
  }

  /** "typing…" in the chat until the reply is sent, refreshed because Signal lets it lapse. */
  private startTyping(chatId: string): void {
    const signal = this.connected;
    if (!signal || signal.aborted) return;
    const until = Date.now() + this.maxMs;
    const known = this.typing.get(chatId);
    if (known) {
      known.until = until;
      return;
    }
    const tick = () => {
      const t = this.typing.get(chatId);
      if (!t || signal.aborted || Date.now() > t.until) {
        this.stopTyping(chatId);
        return;
      }
      this.typingCall("PUT", chatId, signal);
    };
    this.typing.set(chatId, { timer: setInterval(tick, this.refreshMs), until });
    this.typingCall("PUT", chatId, signal);
  }

  private stopTyping(chatId: string): void {
    const t = this.typing.get(chatId);
    if (!t) return;
    clearInterval(t.timer);
    this.typing.delete(chatId);
    const signal = this.connected;
    if (signal && !signal.aborted) this.typingCall("DELETE", chatId, signal);
  }

  private stopAllTyping(): void {
    for (const t of this.typing.values()) clearInterval(t.timer);
    this.typing.clear();
  }

  private typingCall(method: "PUT" | "DELETE", chatId: string, signal: AbortSignal): void {
    let base: string;
    let number: string;
    try {
      ({ serverUrl: base, number } = this.config);
    } catch (err) {
      console.warn("Signal typing indicator skipped:", err instanceof Error ? err.message : err);
      return;
    }
    const path = `/v1/typing-indicator/${encodeURIComponent(number)}`;
    // Only a nicety: a failure is logged and the reply goes out regardless.
    call(this.fetch, base, method, path, { recipient: chatId }, signal).catch((err: unknown) => {
      if (!signal.aborted) console.warn("Signal typing indicator failed:", err instanceof Error ? err.message : err);
    });
  }
}

/** One REST call, its errors mapped to the core's. The server has no auth, so a refusal is about the request. */
async function call(
  doFetch: typeof fetch,
  base: string,
  method: string,
  path: string,
  body: unknown,
  signal: AbortSignal,
): Promise<unknown> {
  let res: Response;
  try {
    res = await doFetch(`${base}${path}`, {
      method,
      signal,
      ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
  } catch (err) {
    if (signal.aborted) throw err;
    throw new BridgeError("Couldn't reach the Signal server. Is it running?");
  }
  if (!res.ok) throw await failure(res);
  const text = await res.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw new BridgeError("The Signal server answered with something that isn't JSON.");
  }
}

async function failure(res: Response): Promise<BridgeError> {
  let why = "";
  try {
    why = str(rec(JSON.parse(await res.text())).error) ?? "";
  } catch {
    // Not JSON: the status says enough.
  }
  if (res.status === 429 || res.status === 413) {
    const seconds = Number(res.headers.get("retry-after"));
    return new RetryAfterError(
      Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 5000,
      "Signal asked to slow down.",
    );
  }
  // Signal-cli's own wording can carry a number but never a secret; keep it short.
  const detail = why ? `: ${why.slice(0, 200)}` : ".";
  return new BridgeError(`The Signal server refused the request (${res.status})${detail}`);
}

/**
 * One websocket message as a bridge event. Only data messages from others become events: the linked number's own
 * (sync messages, or anything from itself), receipts, typing and reactions are left out.
 */
export function toInbound(msg: unknown, self: string): BridgeEvent | undefined {
  const envelope = rec(rec(msg).envelope);
  const sender = str(envelope.sourceNumber) ?? str(envelope.source) ?? str(envelope.sourceUuid);
  if (!sender || sender === self || envelope.syncMessage !== undefined) return undefined;
  const at = typeof envelope.timestamp === "number" ? envelope.timestamp : Date.now();
  const edit = rec(envelope.editMessage);
  const data = rec(edit.dataMessage ?? envelope.dataMessage);
  if (Object.keys(data).length === 0) return undefined;
  const chatId = chatOf(data) ?? sender;
  if (envelope.editMessage !== undefined) {
    const target = edit.targetSentTimestamp;
    if (typeof target !== "number") return undefined;
    return {
      kind: "edit",
      id: `${sender}:${target}@${at}`,
      messageId: `${sender}:${target}`,
      chatId,
      userId: sender,
      text: textOf(data),
      at,
    };
  }
  const removed = rec(data.remoteDelete);
  if (typeof removed.timestamp === "number") {
    return {
      kind: "delete",
      id: `${sender}:${removed.timestamp}@deleted`,
      messageId: `${sender}:${removed.timestamp}`,
      chatId,
      userId: sender,
      at,
    };
  }
  const files: BridgeFile[] = (Array.isArray(data.attachments) ? data.attachments : []).map(rec).flatMap((a) => {
    const id = str(a.id);
    if (!id) return [];
    return [
      {
        id,
        name: str(a.filename) ?? id,
        size: typeof a.size === "number" ? a.size : 0,
        ...(str(a.contentType) ? { contentType: String(a.contentType) } : {}),
      },
    ];
  });
  const text = textOf(data);
  if (!text && files.length === 0) return undefined;
  const userName = str(envelope.sourceName);
  return {
    kind: "message",
    // Signal's message id is its sender plus the sent timestamp: the same pair is the same message (dedupe).
    id: `${sender}:${typeof data.timestamp === "number" ? data.timestamp : at}`,
    chatId,
    userId: sender,
    ...(userName ? { userName } : {}),
    ...(userName && !chatId.startsWith("group.") ? { chatName: userName } : {}),
    text,
    ...(files.length ? { files } : {}),
    at,
  };
}

/** A group message's chat: the REST API's `group.<base64 of the internal id>`. */
function chatOf(data: Json): string | undefined {
  const group = rec(data.groupInfo);
  const internal = str(group.groupId);
  return internal ? `group.${Buffer.from(internal).toString("base64")}` : undefined;
}

/** The text with each mention's placeholder (U+FFFC) as `@Name`, so the core can match bots named in it. */
function textOf(data: Json): string {
  const text = typeof data.message === "string" ? data.message : "";
  const mentions = (Array.isArray(data.mentions) ? data.mentions : []).map(rec);
  if (mentions.length === 0) return text;
  const sorted = [...mentions].sort((a, b) => Number(b.start ?? 0) - Number(a.start ?? 0));
  let out = text;
  for (const m of sorted) {
    const start = Number(m.start);
    const length = Number(m.length ?? 1);
    if (!Number.isInteger(start) || start < 0 || start > out.length) continue;
    const name = str(m.name) ?? str(m.number) ?? "someone";
    out = `${out.slice(0, start)}@${name}${out.slice(start + length)}`;
  }
  return out;
}

function contentType(name: string): string {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  const types: Record<string, string> = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
    pdf: "application/pdf",
    txt: "text/plain",
    md: "text/markdown",
    csv: "text/csv",
    json: "application/json",
    mp3: "audio/mpeg",
    mp4: "video/mp4",
  };
  return types[ext] ?? "application/octet-stream";
}
