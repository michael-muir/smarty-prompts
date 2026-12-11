// The Microsoft Teams bridge (#325): Bot Framework activities arrive at POST /bridges/:id/teams/messages (JWT checked
// with node:crypto against the published keys); replies go out through the Bot Connector REST API.
import { createPublicKey, type JsonWebKey, verify } from "node:crypto";
import type { Bridge, BridgeEvent, BridgeFile, BridgeLimits, MessageRef, OutMessage } from "../types.ts";
import { type AdapterFactory, type BridgeAdapter, BridgeAuthError, BridgeError, RetryAfterError } from "./adapter.ts";
import { fromApp, toMarkup } from "./markup.ts";

export const BOT_FRAMEWORK_OPENID = "https://login.botframework.com/v1/.well-known/openidconfiguration";
export const BOT_FRAMEWORK_ISSUER = "https://api.botframework.com";
const TOKEN_SCOPE = "https://api.botframework.com/.default";
const loginUrl = (tenant: string) =>
  `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`;

/** Teams takes about 28 KB a message; it edits freely; files need a consent flow, so none are sent (yet). */
export const TEAMS_LIMITS: BridgeLimits = { textLength: 28_000, editIntervalMs: 1000, canEdit: true, fileBytes: 0 };

// Clock skew allowed on token times.
const SKEW_S = 300;
// Keys are fetched again after this long, or sooner for an unknown key id (at most once a minute).
const KEYS_TTL_MS = 24 * 60 * 60 * 1000;
const KEYS_RETRY_MS = 60 * 1000;

export const NEEDS_PUBLIC_URL =
  "Teams needs this gateway on a public https address. Set GATEWAY_PUBLIC_URL (for example https://bots.example.com) and restart.";

/** What the inbound route answers. */
export interface TeamsAnswer {
  status: number;
  body?: unknown;
}

type Receiver = (authorization: string | undefined, activity: unknown) => Promise<TeamsAnswer>;

/**
 * Where the HTTP route hands activities to the running Teams adapters: each registers itself by bridge id while its
 * connection is open. The route needs no gateway token; the Bot Framework JWT is its authorization.
 */
export class TeamsHub {
  private readonly receivers = new Map<string, Receiver>();

  register(bridgeId: string, receiver: Receiver): () => void {
    this.receivers.set(bridgeId, receiver);
    return () => {
      if (this.receivers.get(bridgeId) === receiver) this.receivers.delete(bridgeId);
    };
  }

  /** POST /bridges/:id/teams/messages. */
  async receive(bridgeId: string, authorization: string | undefined, activity: unknown): Promise<TeamsAnswer> {
    const r = this.receivers.get(bridgeId);
    // Bot Framework retries a 503, so a message sent while the bridge reconnects still arrives.
    if (!r) return { status: 503, body: { error: "This bridge isn't running." } };
    return r(authorization, activity);
  }
}

export interface TeamsOptions {
  hub: TeamsHub;
  /** GATEWAY_PUBLIC_URL; Teams can't reach the gateway without an https one. */
  publicUrl: string | undefined;
  /** The OpenID metadata to take signing keys from; tests point it at a fake. */
  openIdUrl?: string;
  /** The token endpoint for a tenant; tests point it at a fake. */
  tokenUrl?: (tenant: string) => string;
  now?: () => number;
}

export function teamsFactory(opts: TeamsOptions): AdapterFactory {
  const keys = new KeySet(opts.openIdUrl ?? BOT_FRAMEWORK_OPENID, opts.now ?? Date.now);
  const tokenUrl = opts.tokenUrl ?? loginUrl;
  return {
    kind: "teams",
    secretNames: ["appId", "appPassword", "tenantId"],
    async check(secrets, signal) {
      if (!isHttps(opts.publicUrl)) throw new BridgeError(NEEDS_PUBLIC_URL);
      const tokens = new TokenSource(secrets, tokenUrl, opts.now ?? Date.now);
      await tokens.get(signal);
      return { account: `Azure Bot ${secrets.appId ?? ""}` };
    },
    create(bridge: Bridge, secrets) {
      return new TeamsAdapter(bridge.id, secrets, { ...opts, tokenUrl }, keys);
    },
  };
}

/** The address to give the Azure Bot as its messaging endpoint. */
export function teamsEndpoint(publicUrl: string, bridgeId: string): string {
  return `${publicUrl.replace(/\/+$/, "")}/bridges/${encodeURIComponent(bridgeId)}/teams/messages`;
}

export class TeamsAdapter implements BridgeAdapter {
  readonly limits = TEAMS_LIMITS;
  private readonly bridgeId: string;
  private readonly appId: string;
  private readonly hub: TeamsHub;
  private readonly publicUrl: string | undefined;
  private readonly keys: KeySet;
  private readonly tokens: TokenSource;
  private readonly now: () => number;
  // The connector address each conversation's activities came from; replies must go back there.
  private readonly serviceUrls = new Map<string, string>();

  constructor(
    bridgeId: string,
    secrets: Readonly<Record<string, string>>,
    opts: TeamsOptions & { tokenUrl: (tenant: string) => string },
    keys: KeySet,
  ) {
    this.bridgeId = bridgeId;
    this.appId = secrets.appId ?? "";
    this.hub = opts.hub;
    this.publicUrl = opts.publicUrl;
    this.keys = keys;
    this.now = opts.now ?? Date.now;
    this.tokens = new TokenSource(secrets, opts.tokenUrl, this.now);
  }

  async connect(signal: AbortSignal, onEvent: (event: BridgeEvent) => void): Promise<void> {
    if (signal.aborted) return;
    // No public https address: nothing can arrive, and retrying won't change that.
    if (!isHttps(this.publicUrl)) throw new BridgeAuthError(NEEDS_PUBLIC_URL);
    // A token now, so refused credentials show at once instead of on the first reply.
    await this.tokens.get(signal);
    const unregister = this.hub.register(this.bridgeId, (auth, activity) => this.receive(auth, activity, onEvent));
    onEvent({ kind: "ready" });
    // Activities come in through the hub; this connection is open until the bridge stops.
    await new Promise<void>((resolve) => {
      signal.addEventListener(
        "abort",
        () => {
          unregister();
          resolve();
        },
        { once: true },
      );
    });
  }

  private async receive(
    authorization: string | undefined,
    activity: unknown,
    onEvent: (event: BridgeEvent) => void,
  ): Promise<TeamsAnswer> {
    if (!isRecord(activity)) return { status: 400, body: { error: "Expected an activity." } };
    const serviceUrl = typeof activity.serviceUrl === "string" ? activity.serviceUrl : "";
    const why = await this.verify(authorization, serviceUrl, String(activity.channelId ?? ""));
    if (why) {
      console.warn(`Refused a Teams activity for bridge ${this.bridgeId}: ${why}`);
      return { status: 401, body: { error: "Unauthorized" } };
    }
    const event = toInbound(activity);
    if (event && event.kind !== "ready") {
      this.serviceUrls.set(event.chatId, serviceUrl);
      onEvent(event);
    }
    return { status: 200 };
  }

  /** Why the token doesn't prove the activity came from Bot Framework for this app, or undefined when it does. */
  private async verify(
    authorization: string | undefined,
    serviceUrl: string,
    channelId: string,
  ): Promise<string | undefined> {
    const token = authorization?.match(/^Bearer (.+)$/i)?.[1];
    if (!token) return "no bearer token";
    const parts = token.split(".");
    if (parts.length !== 3) return "not a JWT";
    const [h = "", p = "", s = ""] = parts;
    const header = decodeJson(h);
    const claims = decodeJson(p);
    if (!header || !claims) return "unreadable JWT";
    if (header.alg !== "RS256") return `unexpected algorithm ${String(header.alg)}`;
    const key = await this.keys.find(String(header.kid ?? ""));
    if (!key) return "unknown signing key";
    // Bot Framework endorses each key for the channels that may use it.
    if (Array.isArray(key.endorsements) && !key.endorsements.includes(channelId)) return "key not endorsed";
    let good = false;
    try {
      good = verify("RSA-SHA256", Buffer.from(`${h}.${p}`), createPublicKey({ key: key.jwk, format: "jwk" }), b64(s));
    } catch (err) {
      return `signature check failed: ${err instanceof Error ? err.message : String(err)}`;
    }
    if (!good) return "bad signature";
    const nowS = this.now() / 1000;
    if (claims.iss !== BOT_FRAMEWORK_ISSUER) return "wrong issuer";
    if (claims.aud !== this.appId) return "wrong audience";
    if (typeof claims.exp !== "number" || claims.exp < nowS - SKEW_S) return "expired";
    if (typeof claims.nbf === "number" && claims.nbf > nowS + SKEW_S) return "not valid yet";
    // The connector address must be the one the token was issued for, or replies could be sent elsewhere.
    if (claims.serviceurl !== serviceUrl || !serviceUrl) return "service URL doesn't match the token";
    return undefined;
  }

  async send(chatId: string, message: OutMessage, signal: AbortSignal): Promise<MessageRef> {
    const conversation = message.replyThread ? `${chatId};messageid=${message.replyThread}` : chatId;
    const posted = await this.call("POST", this.activities(chatId, conversation), toActivity(message), signal);
    if (!isRecord(posted) || typeof posted.id !== "string") throw new BridgeError("Teams didn't say what it posted.");
    return { chatId: conversation, id: posted.id };
  }

  async edit(ref: MessageRef, message: OutMessage, signal: AbortSignal): Promise<void> {
    const base = baseConversation(ref.chatId);
    const path = `${this.activities(base, ref.chatId)}/${encodeURIComponent(ref.id)}`;
    await this.call("PUT", path, { ...toActivity(message), id: ref.id }, signal);
  }

  /**
   * Fetches a file someone sent. Its id is the address Teams gave: a pre-signed download address, or an inline
   * attachment on the connector that needs the bot's token. The token only goes to the connector's own addresses.
   */
  async download(file: BridgeFile, signal: AbortSignal): Promise<Uint8Array> {
    if (!isHttpUrl(file.id)) throw new BridgeError(`Teams gave no address for ${file.name}.`);
    const onConnector = [...this.serviceUrls.values()].some((s) => file.id.startsWith(s.replace(/\/*$/, "/")));
    const headers: Record<string, string> = onConnector
      ? { authorization: `Bearer ${await this.tokens.get(signal)}` }
      : {};
    const res = await fetch(file.id, { headers, signal });
    if (res.status === 429) throw new RetryAfterError(1000, "Teams asked to slow down.");
    if (!res.ok) throw new BridgeError(`Teams didn't hand over ${file.name} (${res.status}).`);
    return new Uint8Array(await res.arrayBuffer());
  }

  private activities(chatId: string, conversation: string): string {
    const serviceUrl = this.serviceUrls.get(baseConversation(chatId));
    if (!serviceUrl) throw new BridgeError("Send the bot a message in that Teams chat first.");
    return `${serviceUrl.replace(/\/+$/, "")}/v3/conversations/${encodeURIComponent(conversation)}/activities`;
  }

  private async call(method: string, url: string, body: unknown, signal: AbortSignal): Promise<unknown> {
    const token = await this.tokens.get(signal);
    const res = await fetch(url, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
    const text = await res.text();
    if (res.status === 429) {
      const seconds = Number(res.headers.get("retry-after"));
      throw new RetryAfterError(
        Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 1000,
        "Teams asked to slow down.",
      );
    }
    if (res.status === 401) {
      // The token may have been revoked early: get a new one next time.
      this.tokens.forget();
      throw new BridgeError("Teams refused the bot's sign-in. Try again in a moment.");
    }
    if (res.status === 403) throw new BridgeError("The bot isn't allowed to post in that Teams chat.");
    if (res.status === 404) throw new BridgeError("Teams couldn't find that chat or message.");
    if (!res.ok) throw new BridgeError(`Teams refused the message (${res.status}).`);
    try {
      return text ? JSON.parse(text) : {};
    } catch {
      return {};
    }
  }
}

/** Client-credentials tokens for the Bot Connector, kept until a few minutes before they expire. */
class TokenSource {
  private token: { value: string; until: number } | undefined;
  private readonly secrets: Readonly<Record<string, string>>;
  private readonly url: (tenant: string) => string;
  private readonly now: () => number;

  constructor(secrets: Readonly<Record<string, string>>, url: (tenant: string) => string, now: () => number) {
    this.secrets = secrets;
    this.url = url;
    this.now = now;
  }

  forget(): void {
    this.token = undefined;
  }

  async get(signal: AbortSignal): Promise<string> {
    if (this.token && this.token.until > this.now()) return this.token.value;
    const res = await fetch(this.url(this.secrets.tenantId ?? ""), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: this.secrets.appId ?? "",
        client_secret: this.secrets.appPassword ?? "",
        scope: TOKEN_SCOPE,
      }),
      signal,
    });
    const json: unknown = await res.json().catch(() => undefined);
    if (res.status === 429) {
      const seconds = Number(res.headers.get("retry-after"));
      throw new RetryAfterError(
        Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 1000,
        "Microsoft asked to slow down.",
      );
    }
    if (res.status === 400 || res.status === 401) {
      throw new BridgeAuthError("Microsoft refused the app ID, password or tenant ID.");
    }
    if (!res.ok || !isRecord(json) || typeof json.access_token !== "string") {
      throw new BridgeError(`Couldn't sign in to Microsoft (${res.status}).`);
    }
    const expiresIn = typeof json.expires_in === "number" ? json.expires_in : 3600;
    this.token = { value: json.access_token, until: this.now() + Math.max(60, expiresIn - 300) * 1000 };
    return this.token.value;
  }
}

interface SigningKey {
  jwk: JsonWebKey;
  endorsements?: unknown[];
}

/** Bot Framework's published signing keys, from its OpenID metadata. Shared by every Teams bridge. */
class KeySet {
  private keys = new Map<string, SigningKey>();
  private fetchedAt = 0;
  private loading: Promise<void> | undefined;
  private readonly openIdUrl: string;
  private readonly now: () => number;

  constructor(openIdUrl: string, now: () => number) {
    this.openIdUrl = openIdUrl;
    this.now = now;
  }

  async find(kid: string): Promise<SigningKey | undefined> {
    const age = this.now() - this.fetchedAt;
    const stale = age > KEYS_TTL_MS || (!this.keys.has(kid) && age > KEYS_RETRY_MS);
    if (stale) {
      this.loading ??= this.load().finally(() => {
        this.loading = undefined;
      });
      await this.loading.catch((err: unknown) =>
        console.warn("Couldn't fetch the Bot Framework signing keys:", err instanceof Error ? err.message : err),
      );
    }
    return this.keys.get(kid);
  }

  private async load(): Promise<void> {
    // Fetched without a request's signal: one slow request mustn't cancel the load others wait on.
    const signal = AbortSignal.timeout(10_000);
    const meta: unknown = await (await fetch(this.openIdUrl, { signal })).json();
    if (!isRecord(meta) || typeof meta.jwks_uri !== "string") throw new Error("no jwks_uri in the OpenID metadata");
    const jwks: unknown = await (await fetch(meta.jwks_uri, { signal })).json();
    if (!isRecord(jwks) || !Array.isArray(jwks.keys)) throw new Error("no keys in the key set");
    const keys = new Map<string, SigningKey>();
    for (const k of jwks.keys.filter(isRecord)) {
      if (typeof k.kid !== "string" || k.kty !== "RSA" || typeof k.n !== "string" || typeof k.e !== "string") continue;
      keys.set(k.kid, {
        jwk: { kty: "RSA", n: k.n, e: k.e },
        ...(Array.isArray(k.endorsements) ? { endorsements: k.endorsements } : {}),
      });
    }
    this.keys = keys;
    this.fetchedAt = this.now();
  }
}

/** A verified activity as a bridge event: messages, card button presses, edits and deletes. */
export function toInbound(a: Record<string, unknown>): BridgeEvent | undefined {
  const conversation = isRecord(a.conversation) ? a.conversation : {};
  const from = isRecord(a.from) ? a.from : {};
  const fullId = String(conversation.id ?? "");
  const chatId = baseConversation(fullId);
  const id = typeof a.id === "string" ? a.id : "";
  const userId = String(from.aadObjectId ?? from.id ?? "");
  if (!chatId || !id) return undefined;
  const at = time(a.timestamp);
  if (a.type === "message") {
    // An Adaptive Card's Action.Submit comes back as a message with the button's data in `value`.
    if (isRecord(a.value) && typeof a.value.bridgePayload === "string") {
      const replyTo = typeof a.replyToId === "string" ? a.replyToId : undefined;
      return {
        kind: "button",
        id,
        chatId,
        userId,
        payload: a.value.bridgePayload,
        ...(replyTo ? { message: { chatId: fullId, id: replyTo } } : {}),
        at,
      };
    }
    const files: BridgeFile[] = (Array.isArray(a.attachments) ? a.attachments : []).filter(isRecord).flatMap((f) => {
      const content = isRecord(f.content) ? f.content : {};
      const url = typeof content.downloadUrl === "string" ? content.downloadUrl : f.contentUrl;
      if (typeof url !== "string" || f.contentType === "text/html") return [];
      return [
        {
          id: url,
          name: String(f.name ?? "file"),
          size: 0,
          ...(typeof f.contentType === "string" && !f.contentType.startsWith("application/vnd.microsoft")
            ? { contentType: f.contentType }
            : {}),
        },
      ];
    });
    const thread = fullId.match(/;messageid=(.+)$/)?.[1];
    const conversationName = typeof conversation.name === "string" ? conversation.name : undefined;
    return {
      kind: "message",
      id,
      chatId,
      userId,
      ...(typeof from.name === "string" ? { userName: from.name } : {}),
      ...(conversationName ? { chatName: conversationName } : {}),
      text: plainText(String(a.text ?? "")),
      ...(files.length ? { files } : {}),
      ...(thread ? { replyThread: thread } : {}),
      at,
    };
  }
  if (a.type === "messageUpdate") {
    return {
      kind: "edit",
      id: `${id}@${String(a.timestamp ?? at)}`,
      messageId: id,
      chatId,
      userId,
      text: plainText(String(a.text ?? "")),
      at,
    };
  }
  if (a.type === "messageDelete") {
    return { kind: "delete", id: `${id}@deleted`, messageId: id, chatId, ...(userId ? { userId } : {}), at };
  }
  return undefined;
}

/** A message activity: Markdown text, buttons as an Adaptive Card, and a note for files Teams can't take yet. */
export function toActivity(m: OutMessage): Record<string, unknown> {
  let text = toMarkup("teams", m.text);
  if (m.files?.length) {
    const names = m.files.map((f) => f.name).join(", ");
    text = `${text}${text ? "\n\n" : ""}_Files can't be sent to Teams yet: ${names} (in the bot's workspace)._`;
  }
  const activity: Record<string, unknown> = { type: "message", textFormat: "markdown", text };
  if (m.buttons?.length) {
    activity.attachments = [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        content: {
          type: "AdaptiveCard",
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          version: "1.4",
          body: [],
          actions: m.buttons.map((b) => ({
            type: "Action.Submit",
            title: b.label,
            data: { bridgePayload: b.payload },
            ...(b.style === "primary" ? { style: "positive" } : b.style === "danger" ? { style: "destructive" } : {}),
          })),
        },
      },
    ];
  } else activity.attachments = [];
  return activity;
}

/** A Teams channel thread is "<channel>;messageid=<root>"; the chat is the channel. */
function baseConversation(id: string): string {
  return id.replace(/;messageid=.*$/, "");
}

/** Teams text (HTML, `<at>Name</at>` mentions) as Markdown with `@Name`, so the core can match bots named in it. */
function plainText(text: string): string {
  return fromApp("teams", text.replace(/&nbsp;/g, " "));
}

function isHttpUrl(url: string): boolean {
  try {
    const p = new URL(url).protocol;
    return p === "https:" || p === "http:";
  } catch {
    return false;
  }
}

function isHttps(url: string | undefined): boolean {
  if (!url) return false;
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}

function decodeJson(part: string): Record<string, unknown> | undefined {
  try {
    const v: unknown = JSON.parse(b64(part).toString("utf8"));
    return isRecord(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

function b64(part: string): Buffer {
  return Buffer.from(part, "base64url");
}

function time(v: unknown): number {
  const t = typeof v === "string" ? Date.parse(v) : Number.NaN;
  return Number.isFinite(t) ? t : Date.now();
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
