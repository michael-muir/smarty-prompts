// Matrix bridge adapter (#353): the client-server API against any homeserver, /sync long polling, no E2EE.
import { randomBytes } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { basename, extname } from "node:path";
import type {
  Bridge,
  BridgeEvent,
  BridgeFile,
  BridgeInput,
  BridgeLimits,
  ChatInfo,
  MessageRef,
  OutMessage,
} from "../types.ts";
import {
  type AdapterFactory,
  type AdapterHost,
  type BridgeAdapter,
  BridgeAuthError,
  BridgeError,
  RetryAfterError,
} from "./adapter.ts";
import { toTelegramHtml } from "./markup.ts";

/** How long one /sync waits for news (FR-MSG2-4). */
export const SYNC_TIMEOUT_MS = 30_000;

export const MATRIX_LIMITS: BridgeLimits = {
  // Events are capped at 64 KB on the wire; HTML doubles the text, so this leaves room.
  textLength: 16_000,
  editIntervalMs: 1_500,
  canEdit: true,
  fileBytes: 20 * 1024 * 1024,
  // Matrix has no buttons: cards keep their `approve N` line, and reactions answer them (handled here).
  buttons: 0,
};

/** Told once in an encrypted room before the bot leaves it. */
export const ENCRYPTED_NOTICE =
  "This room is end-to-end encrypted, which I can't read yet, so I'm leaving. Invite me to an unencrypted room instead.";

const CLIENT = "/_matrix/client/v3";
const APPROVE = "✅";
const DENY = "❌";
/** Cards remembered for reactions, and encrypted rooms remembered, in the saved state. */
const MAX_CARDS = 200;
const MAX_ENCRYPTED = 500;
/** Failed calls whose txn ids are kept for a retry. */
const MAX_RETRY_TXNS = 100;
const IMAGE_TYPES = new Set([".jpg", ".jpeg", ".png", ".gif", ".webp"]);

/** Room events the bridge reads; everything else is filtered out by the homeserver. */
const SYNC_FILTER = JSON.stringify({
  presence: { not_types: ["*"] },
  account_data: { not_types: ["*"] },
  room: {
    account_data: { not_types: ["*"] },
    ephemeral: { not_types: ["*"] },
    state: { types: ["m.room.name", "m.room.encryption", "m.room.member"], lazy_load_members: true },
    timeline: {
      types: [
        "m.room.message",
        "m.reaction",
        "m.room.redaction",
        "m.room.member",
        "m.room.name",
        "m.room.encryption",
        "m.room.encrypted",
      ],
    },
  },
});

export interface MatrixOptions {
  fetch?: typeof fetch;
  /** /sync's long-poll timeout, for tests. */
  syncTimeoutMs?: number;
}

type Json = Record<string, unknown>;

const rec = (v: unknown): Json => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const enc = encodeURIComponent;

/** What the adapter keeps across restarts with `host.state`. */
interface MatrixState {
  nextBatch?: string;
  /** Posted event id → the approval number its card carries. */
  cards?: [string, number][];
  encrypted?: string[];
}

function readState(v: unknown): MatrixState {
  const s = rec(v);
  const cards = list(s.cards).filter(
    (c): c is [string, number] => Array.isArray(c) && typeof c[0] === "string" && typeof c[1] === "number",
  );
  const encrypted = list(s.encrypted).filter((r): r is string => typeof r === "string");
  return { ...(str(s.nextBatch) ? { nextBatch: str(s.nextBatch) } : {}), cards, encrypted };
}

/** The homeserver's base URL, without a trailing slash; refuses anything but http(s). */
export function homeserverOf(config: Readonly<Record<string, string>> | undefined): string {
  const raw = (config?.homeserver ?? "").trim();
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BridgeError("Matrix needs the homeserver's address, like https://matrix.example.org.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new BridgeError("The homeserver's address must start with https:// (or http:// on your own network).");
  }
  return url.href.replace(/\/+$/, "");
}

/** The approval number a card's text carries (`Reply approve 3 or deny 3.`), if it is a card. */
export function cardNumber(text: string): number | undefined {
  const m = /approve (\d{1,6})`? or `?deny \1\b/.exec(text);
  return m?.[1] ? Number(m[1]) : undefined;
}

/** A reply's quoted fallback (`> <@ann:x> earlier`) and the blank line after it, which aren't what was said. */
function stripFallback(body: string): string {
  const lines = body.split("\n");
  let i = 0;
  while (i < lines.length && (lines[i] ?? "").startsWith(">")) i++;
  if (i === 0) return body;
  while (i < lines.length && (lines[i] ?? "").trim() === "") i++;
  return lines.slice(i).join("\n");
}

const FILE_TYPES: Record<string, string> = {
  "m.image": "image",
  "m.file": "file",
  "m.audio": "audio",
  "m.video": "video",
};

/**
 * Turns one room timeline event into events for the core. The bot's own events and anything that isn't a message,
 * an edit or a redaction are skipped here; reactions are handled by the adapter, which knows the cards.
 */
export function matrixInbound(roomId: string, event: Json, self: string): BridgeInput[] {
  const id = str(event.event_id);
  const sender = str(event.sender);
  if (!id || !sender || sender === self) return [];
  const at = typeof event.origin_server_ts === "number" ? event.origin_server_ts : Date.now();
  const content = rec(event.content);
  if (event.type === "m.room.redaction") {
    const target = str(event.redacts) ?? str(content.redacts);
    return target ? [{ kind: "delete", id, messageId: target, chatId: roomId, userId: sender, at }] : [];
  }
  if (event.type !== "m.room.message") return [];
  const relates = rec(content["m.relates_to"]);
  if (relates.rel_type === "m.replace") {
    const target = str(relates.event_id);
    const text = str(rec(content["m.new_content"]).body) ?? "";
    return target ? [{ kind: "edit", id, messageId: target, chatId: roomId, userId: sender, text, at }] : [];
  }
  const msgtype = str(content.msgtype) ?? "";
  const body = typeof content.body === "string" ? content.body : "";
  const fallback = FILE_TYPES[msgtype];
  const mxc = str(content.url);
  if (fallback) {
    if (!mxc?.startsWith("mxc://")) return [];
    const info = rec(content.info);
    const type = str(info.mimetype);
    const name = str(content.filename) ?? (body || fallback);
    // With `filename` set, `body` is a caption; without it, `body` is the file's name.
    const caption = str(content.filename) && body !== name ? body : "";
    const file: BridgeFile = {
      id: mxc,
      name,
      size: typeof info.size === "number" ? info.size : 0,
      ...(type ? { contentType: type } : {}),
    };
    return [{ kind: "message", id, chatId: roomId, userId: sender, text: caption, files: [file], at }];
  }
  if (msgtype !== "m.text" && msgtype !== "m.notice" && msgtype !== "m.emote") return [];
  const text = rec(relates["m.in_reply_to"]).event_id ? stripFallback(body) : body;
  if (text.trim() === "") return [];
  return [{ kind: "message", id, chatId: roomId, userId: sender, text, at }];
}

/** Maps a homeserver error to the bridge's errors; never names the token. */
async function failure(res: Response, what: string): Promise<BridgeError> {
  let body: Json = {};
  try {
    body = rec(await res.json());
  } catch {
    // Not JSON (a proxy's page); the status says enough.
  }
  const code = str(body.errcode) ?? `HTTP ${res.status}`;
  if (res.status === 429 || code === "M_LIMIT_EXCEEDED") {
    const ms = typeof body.retry_after_ms === "number" ? body.retry_after_ms : undefined;
    const header = Number(res.headers.get("retry-after"));
    return new RetryAfterError(ms ?? (Number.isFinite(header) && header > 0 ? header * 1000 : 1000));
  }
  if (code === "M_UNKNOWN_TOKEN" || code === "M_MISSING_TOKEN" || res.status === 401) {
    return new BridgeAuthError("The Matrix homeserver refused the access token.");
  }
  return new BridgeError(`Matrix couldn't ${what} (${code}).`);
}

class MatrixClient {
  readonly base: string;
  private readonly token: string;
  private readonly fetch: typeof fetch;

  constructor(base: string, token: string, f: typeof fetch) {
    this.base = base;
    this.token = token;
    this.fetch = f;
  }

  /** One authenticated call; resolves with the JSON answer, throws the bridge's errors. */
  async call(
    method: string,
    path: string,
    what: string,
    signal: AbortSignal,
    body?: Json | Uint8Array,
    type?: string,
  ): Promise<Json> {
    const res = await this.raw(method, path, signal, body, type);
    if (!res.ok) throw await failure(res, what);
    try {
      return rec(await res.json());
    } catch {
      throw new BridgeError(`Matrix answered ${what} with something that isn't JSON.`);
    }
  }

  raw(method: string, path: string, signal: AbortSignal, body?: Json | Uint8Array, type?: string): Promise<Response> {
    const bytes = body instanceof Uint8Array;
    const headers: Record<string, string> = { authorization: `Bearer ${this.token}` };
    if (body !== undefined) headers["content-type"] = bytes ? (type ?? "application/octet-stream") : "application/json";
    return this.fetch(`${this.base}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: body instanceof Uint8Array ? new Uint8Array(body) : JSON.stringify(body) }),
      signal,
    });
  }

  async whoami(signal: AbortSignal): Promise<string> {
    const me = str((await this.call("GET", `${CLIENT}/account/whoami`, "check the access token", signal)).user_id);
    if (!me) throw new BridgeError("The homeserver didn't say which account the token is for.");
    return me;
  }
}

export class MatrixAdapter implements BridgeAdapter {
  readonly limits = MATRIX_LIMITS;
  private readonly client: MatrixClient | undefined;
  private readonly configError: BridgeError | undefined;
  private readonly syncTimeoutMs: number;
  private readonly bridge: Bridge;
  private readonly host: AdapterHost | undefined;
  private readonly state: MatrixState;
  private readonly cards: Map<string, number>;
  private readonly encrypted: Set<string>;
  /** Room names seen in sync state, so an encrypted room keeps its name after the bot left it. */
  private readonly names = new Map<string, string>();
  /** Txn ids of calls that failed, by room and content, so the same call again reuses its id (no double posts). */
  private readonly retryTxns = new Map<string, string>();
  private readonly txnPrefix = `sp${randomBytes(6).toString("hex")}`;
  private txnCount = 0;
  private self = "";

  constructor(bridge: Bridge, secrets: Readonly<Record<string, string>>, host?: AdapterHost, opts: MatrixOptions = {}) {
    this.bridge = bridge;
    this.host = host;
    this.syncTimeoutMs = opts.syncTimeoutMs ?? SYNC_TIMEOUT_MS;
    const token = secrets.accessToken ?? "";
    try {
      this.client = token ? new MatrixClient(homeserverOf(bridge.config), token, opts.fetch ?? fetch) : undefined;
    } catch (err) {
      this.configError = err instanceof BridgeError ? err : new BridgeError(String(err));
    }
    this.state = readState(host?.state.get());
    this.cards = new Map(this.state.cards);
    this.encrypted = new Set(this.state.encrypted);
  }

  /** The saved sync position, for tests. */
  get position(): string | undefined {
    return this.state.nextBatch;
  }

  async connect(signal: AbortSignal, onEvent: (event: BridgeEvent) => void): Promise<void> {
    const client = this.need();
    try {
      this.self = await client.whoami(signal);
      // A new bridge doesn't answer old history: its first batch only takes the position, names and invites.
      let fresh = this.state.nextBatch === undefined;
      let first = true;
      while (!signal.aborted) {
        const since = this.state.nextBatch;
        const query = new URLSearchParams({
          filter: SYNC_FILTER,
          // The first sync returns at once, so the bridge shows as connected without a 30 s wait.
          timeout: String(first ? 0 : this.syncTimeoutMs),
          ...(since ? { since } : {}),
        });
        const batch = await client.call("GET", `${CLIENT}/sync?${query}`, "sync", signal);
        if (first) {
          first = false;
          onEvent({ kind: "ready" });
        }
        await this.handleBatch(client, batch, fresh, signal, onEvent);
        fresh = false;
        const next = str(batch.next_batch);
        if (next) {
          this.state.nextBatch = next;
          this.save();
        }
      }
    } catch (err) {
      if (signal.aborted) return;
      throw err;
    }
  }

  async send(chatId: string, message: OutMessage, signal: AbortSignal): Promise<MessageRef> {
    const client = this.need();
    if (this.encrypted.has(chatId)) {
      throw new BridgeError("That Matrix room is end-to-end encrypted, which the bridge doesn't support.");
    }
    const files = await this.checkFiles(message);
    const ref = await this.post(client, chatId, textContent(message.text), signal);
    const n = cardNumber(message.text);
    if (n !== undefined) this.rememberCard(ref.id, n);
    for (const f of files) {
      const bytes = await readFile(f.path);
      const up = await client.call(
        "POST",
        `/_matrix/media/v3/upload?filename=${enc(f.name)}`,
        `upload ${f.name}`,
        signal,
        new Uint8Array(bytes),
        contentTypeOf(f.name),
      );
      const uri = str(up.content_uri);
      if (!uri) throw new BridgeError(`Matrix didn't say where it put ${f.name}.`);
      const image = IMAGE_TYPES.has(extname(f.name).toLowerCase());
      await this.post(
        client,
        chatId,
        {
          msgtype: image ? "m.image" : "m.file",
          body: f.name,
          filename: f.name,
          url: uri,
          info: { size: f.size, mimetype: contentTypeOf(f.name) },
        },
        signal,
      );
    }
    return ref;
  }

  async edit(ref: MessageRef, message: OutMessage, signal: AbortSignal): Promise<void> {
    const client = this.need();
    const content = textContent(message.text);
    await this.post(
      client,
      ref.chatId,
      {
        ...content,
        body: `* ${String(content.body)}`,
        ...(content.formatted_body === undefined ? {} : { formatted_body: `* ${String(content.formatted_body)}` }),
        "m.new_content": content,
        "m.relates_to": { rel_type: "m.replace", event_id: ref.id },
      },
      signal,
    );
  }

  /** Authenticated media first (Matrix 1.11); homeservers that don't know it yet still serve the v3 address. */
  async download(file: BridgeFile, signal: AbortSignal): Promise<Uint8Array> {
    const client = this.need();
    const m = /^mxc:\/\/([^/]+)\/([^/?#]+)$/.exec(file.id);
    if (!m?.[1] || !m[2]) throw new BridgeError(`${file.name} has an address Matrix can't download from.`);
    const path = `${enc(m[1])}/${enc(m[2])}`;
    let res = await client.raw("GET", `/_matrix/client/v1/media/download/${path}`, signal);
    if (res.status === 404 || res.status === 400 || res.status === 405) {
      const old = await res.json().catch(() => ({}));
      const code = str(rec(old).errcode);
      if (code === undefined || code === "M_UNRECOGNIZED") {
        res = await client.raw("GET", `/_matrix/media/v3/download/${path}`, signal);
      } else {
        throw new BridgeError(`Matrix didn't hand over ${file.name} (${code}).`);
      }
    }
    if (!res.ok) throw await failure(res, `download ${file.name}`);
    return new Uint8Array(await res.arrayBuffer());
  }

  async chatInfo(chatId: string, signal: AbortSignal): Promise<ChatInfo> {
    const client = this.need();
    const known = this.names.get(chatId);
    // The bot left encrypted rooms, so their state can't be read any more.
    if (this.encrypted.has(chatId)) return { ...(known ? { name: known } : {}), encrypted: true };
    const room = `${CLIENT}/rooms/${enc(chatId)}/state`;
    const name = await this.stateOrNone(client, `${room}/m.room.name/`, "read the room's name", signal);
    const encryption = await this.stateOrNone(client, `${room}/m.room.encryption/`, "read the room's settings", signal);
    const found = str(name?.name) ?? known;
    return { ...(found ? { name: found } : {}), ...(encryption ? { encrypted: true } : {}) };
  }

  /** A state event's content, or undefined when the room has none of that type. */
  private async stateOrNone(client: MatrixClient, path: string, what: string, signal: AbortSignal) {
    const res = await client.raw("GET", path, signal);
    if (res.status === 404) return undefined;
    if (!res.ok) throw await failure(res, what);
    return rec(await res.json());
  }

  private async handleBatch(
    client: MatrixClient,
    batch: Json,
    fresh: boolean,
    signal: AbortSignal,
    onEvent: (event: BridgeEvent) => void,
  ): Promise<void> {
    const rooms = rec(batch.rooms);
    for (const [roomId, room] of Object.entries(rec(rooms.invite))) {
      await this.invited(client, roomId, list(rec(rec(room).invite_state).events).map(rec), signal, onEvent);
    }
    for (const [roomId, roomValue] of Object.entries(rec(rooms.join))) {
      const room = rec(roomValue);
      const state = list(rec(room.state).events).map(rec);
      const timeline = list(rec(room.timeline).events).map(rec);
      for (const e of [...state, ...timeline]) {
        if (e.type === "m.room.name") {
          const name = str(rec(e.content).name);
          if (name) this.names.set(roomId, name);
        }
      }
      const turned = [...state, ...timeline].find(
        (e) => e.type === "m.room.encryption" || e.type === "m.room.encrypted",
      );
      if (turned) {
        if (!this.encrypted.has(roomId)) await this.leaveEncrypted(client, roomId, str(turned.sender), signal, onEvent);
        continue;
      }
      if (fresh) continue;
      for (const e of timeline) {
        if (e.type === "m.reaction") {
          const answer = this.reaction(roomId, e);
          if (answer) onEvent(answer);
          continue;
        }
        for (const event of matrixInbound(roomId, e, this.self)) onEvent(event);
      }
    }
  }

  /** Joins only on an invite from an allowed person; an encrypted room gets one plain reply, then a leave. */
  private async invited(
    client: MatrixClient,
    roomId: string,
    events: Json[],
    signal: AbortSignal,
    onEvent: (event: BridgeEvent) => void,
  ): Promise<void> {
    const invite = events.find((e) => e.type === "m.room.member" && e.state_key === this.self);
    const inviter = str(invite?.sender);
    if (!inviter || !this.bridge.allow.includes(inviter)) return;
    const name = str(rec(events.find((e) => e.type === "m.room.name")?.content).name);
    if (name) this.names.set(roomId, name);
    try {
      await client.call("POST", `${CLIENT}/rooms/${enc(roomId)}/join`, "join the room", signal, {});
      if (events.some((e) => e.type === "m.room.encryption")) {
        await this.leaveEncrypted(client, roomId, inviter, signal, onEvent);
      }
    } catch (err) {
      if (err instanceof BridgeAuthError || signal.aborted) throw err;
      // One room that won't take the bot mustn't stop the bridge; the invite stays for another try.
      console.warn(`Matrix bridge couldn't join ${roomId}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Says once that encrypted rooms aren't supported, leaves, and shows the room in recent chats as encrypted. */
  private async leaveEncrypted(
    client: MatrixClient,
    roomId: string,
    by: string | undefined,
    signal: AbortSignal,
    onEvent: (event: BridgeEvent) => void,
  ): Promise<void> {
    this.encrypted.add(roomId);
    this.state.encrypted = [...this.encrypted].slice(-MAX_ENCRYPTED);
    this.save();
    try {
      await this.post(client, roomId, { msgtype: "m.notice", body: ENCRYPTED_NOTICE }, signal);
      await client.call("POST", `${CLIENT}/rooms/${enc(roomId)}/leave`, "leave the room", signal, {});
    } catch (err) {
      if (err instanceof BridgeAuthError || signal.aborted) throw err;
      console.warn(`Matrix bridge couldn't leave encrypted room ${roomId}: ${String(err)}`);
    }
    // The core drops it unless `by` is allowed, and shows it in recent chats marked encrypted (via chatInfo).
    if (by && by !== this.self && !this.bridge.links.some((l) => l.chatId === roomId)) {
      onEvent({ kind: "message", id: `encrypted:${roomId}`, chatId: roomId, userId: by, text: "", at: Date.now() });
    }
  }

  /** A ✅ / ❌ on a card is that person's `approve N` / `deny N`; the core checks who may answer. */
  private reaction(roomId: string, e: Json): BridgeInput | undefined {
    const id = str(e.event_id);
    const sender = str(e.sender);
    const relates = rec(rec(e.content)["m.relates_to"]);
    if (!id || !sender || sender === this.self || relates.rel_type !== "m.annotation") return undefined;
    const target = str(relates.event_id);
    const n = target ? this.cards.get(target) : undefined;
    if (n === undefined) return undefined;
    const key = (str(relates.key) ?? "").replace(/️/g, "");
    const verb = key === APPROVE ? "approve" : key === DENY ? "deny" : undefined;
    if (!verb) return undefined;
    const at = typeof e.origin_server_ts === "number" ? e.origin_server_ts : Date.now();
    return { kind: "message", id, chatId: roomId, userId: sender, text: `${verb} ${n}`, at };
  }

  /**
   * Sends one event. A call that failed keeps its txn id, so the same content to the same room again (the core's
   * retry after a 429) reuses it and the homeserver posts it once.
   */
  private async post(client: MatrixClient, roomId: string, content: Json, signal: AbortSignal): Promise<MessageRef> {
    const key = `${roomId}\n${JSON.stringify(content)}`;
    const txn = this.retryTxns.get(key) ?? `${this.txnPrefix}.${++this.txnCount}`;
    this.retryTxns.delete(key);
    try {
      const sent = await client.call(
        "PUT",
        `${CLIENT}/rooms/${enc(roomId)}/send/m.room.message/${enc(txn)}`,
        "post the message",
        signal,
        content,
      );
      const eventId = str(sent.event_id);
      if (!eventId) throw new BridgeError("Matrix didn't say which message it posted.");
      return { chatId: roomId, id: eventId };
    } catch (err) {
      // Only a rate limit or a lost connection is tried again; reusing the id after a refusal could swallow a later,
      // identical message the homeserver did post the first time.
      if (err instanceof BridgeError && !(err instanceof RetryAfterError)) throw err;
      this.retryTxns.set(key, txn);
      for (const old of this.retryTxns.keys()) {
        if (this.retryTxns.size <= MAX_RETRY_TXNS) break;
        this.retryTxns.delete(old);
      }
      throw err;
    }
  }

  private rememberCard(eventId: string, n: number): void {
    this.cards.set(eventId, n);
    for (const old of this.cards.keys()) {
      if (this.cards.size <= MAX_CARDS) break;
      this.cards.delete(old);
    }
    this.state.cards = [...this.cards];
    this.save();
  }

  private save(): void {
    try {
      this.host?.state.set(this.state);
    } catch (err) {
      console.warn(`Matrix bridge couldn't save its sync position: ${err instanceof Error ? err.message : err}`);
    }
  }

  private need(): MatrixClient {
    if (this.configError) throw this.configError;
    if (!this.client) throw new BridgeAuthError("The Matrix bridge needs an access token.");
    return this.client;
  }

  /** Refuses the whole message before posting anything when a file is missing or too big. */
  private async checkFiles(message: OutMessage): Promise<{ name: string; path: string; size: number }[]> {
    const out: { name: string; path: string; size: number }[] = [];
    for (const f of message.files ?? []) {
      const name = f.name || basename(f.path);
      const size = (await stat(f.path)).size;
      if (size > this.limits.fileBytes) throw new BridgeError(`${name} is too big for Matrix (over 20 MB).`);
      out.push({ name, path: f.path, size });
    }
    return out;
  }
}

/** A text message: the Markdown as the plain body, and HTML (Matrix's subset covers these tags) to show. */
function textContent(md: string): Json {
  const html = toTelegramHtml(md);
  if (html === md) return { msgtype: "m.text", body: md };
  // HTML collapses line breaks, except inside <pre>.
  const formatted = html
    .split(/(<pre>[\s\S]*?<\/pre>)/)
    .map((part) => (part.startsWith("<pre>") ? part : part.replace(/\n/g, "<br>")))
    .join("");
  return { msgtype: "m.text", body: md, format: "org.matrix.custom.html", formatted_body: formatted };
}

const CONTENT_TYPES: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".json": "application/json",
  ".csv": "text/csv",
};

function contentTypeOf(name: string): string {
  return CONTENT_TYPES[extname(name).toLowerCase()] ?? "application/octet-stream";
}

/** The Matrix kind: a bot account's access token on any homeserver. */
export function matrixFactory(opts: MatrixOptions = {}): AdapterFactory {
  return {
    kind: "matrix",
    secretNames: ["accessToken"],
    fields: [
      {
        name: "homeserver",
        label: "Homeserver",
        secret: false,
        required: true,
        hint: "The bot account's homeserver, like https://matrix.example.org.",
      },
      {
        name: "accessToken",
        label: "Access token",
        secret: true,
        required: true,
        hint: "From the bot account's settings (Help & About › Access token). Use a separate account for the bot.",
      },
    ],
    async check(secrets, signal, config) {
      const token = secrets.accessToken ?? "";
      if (!token) throw new BridgeAuthError("Matrix needs the bot account's access token.");
      const client = new MatrixClient(homeserverOf(config), token, opts.fetch ?? fetch);
      return { account: await client.whoami(signal) };
    },
    create: (bridge, secrets, host) => new MatrixAdapter(bridge, secrets, host, opts),
  };
}
