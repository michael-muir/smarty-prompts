// WhatsApp bridge adapter (#352): Meta's WhatsApp Cloud API. Inbound through the shared webhook (signed with the app
// secret), outbound through the Graph API, within WhatsApp's 24-hour window.
import { createHmac, timingSafeEqual } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { basename, extname } from "node:path";
import type {
  Bridge,
  BridgeEvent,
  BridgeField,
  BridgeFile,
  BridgeInput,
  BridgeLimits,
  MessageRef,
  OutMessage,
  WebhookAnswer,
  WebhookRequest,
} from "../types.ts";
import {
  type AdapterFactory,
  type AdapterHost,
  type BridgeAdapter,
  BridgeAuthError,
  BridgeError,
  RetryAfterError,
  WindowClosedError,
} from "./adapter.ts";
import { splitText } from "./markup.ts";

/** The Graph API, version pinned here only. */
export const GRAPH_API = "https://graph.facebook.com/v23.0";

/** WhatsApp takes free-form messages only within 24 hours of the person's last message. */
export const WINDOW_MS = 24 * 60 * 60 * 1000;

export const WHATSAPP_LIMITS: BridgeLimits = {
  textLength: 4_096,
  editIntervalMs: 0,
  // WhatsApp can't edit a sent message: the core posts one final reply per turn.
  canEdit: false,
  fileBytes: 20 * 1024 * 1024,
  buttons: 3,
  buttonTitle: 20,
};

export const NEEDS_PUBLIC_URL =
  "WhatsApp needs this gateway on a public https address. Set GATEWAY_PUBLIC_URL (for example https://bots.example.com) and restart.";

export const NEEDS_TEMPLATE =
  "A reply is waiting for someone whose 24-hour WhatsApp window has closed. Set a message template on this bridge so they're told, or it waits until they write again.";

/** An interactive message's body is at most 1,024 characters. */
const INTERACTIVE_BODY = 1_024;
/** Images sent as images must be JPEG or PNG and at most 5 MB; anything else goes as a document. */
const IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_TYPES: Record<string, string> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png" };
/** Chats whose last inbound time is kept; older ones are closed anyway. */
const MAX_CHATS = 1_000;

const FIELDS: readonly BridgeField[] = [
  { name: "phoneNumberId", label: "Phone number ID", secret: false, required: true, hint: "From WhatsApp › API Setup" },
  {
    name: "accessToken",
    label: "Access token",
    secret: true,
    required: true,
    hint: "A system user's permanent token",
  },
  { name: "appSecret", label: "App secret", secret: true, required: true, hint: "From App settings › Basic" },
  {
    name: "verifyToken",
    label: "Verify token",
    secret: false,
    required: true,
    hint: "Any phrase; paste the same into the webhook settings",
  },
  {
    name: "template",
    label: "Message template",
    secret: false,
    required: false,
    hint: "An approved template sent when a reply waits outside the 24-hour window",
  },
  { name: "templateLanguage", label: "Template language", secret: false, required: false, default: "en_US" },
];

export interface WhatsAppOptions {
  /** GATEWAY_PUBLIC_URL; Meta can't reach the gateway without an https one. */
  publicUrl: string | undefined;
  /** The Graph API base, for tests. */
  apiBase?: string;
  fetch?: typeof fetch;
  now?: () => number;
}

type Json = Record<string, unknown>;

const rec = (v: unknown): Json => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);
const isHttps = (url: string | undefined): boolean => url !== undefined && /^https:\/\/[^/]+/i.test(url);

/** The `X-Hub-Signature-256` value Meta sends for this body. */
export function whatsappSignature(body: Uint8Array, appSecret: string): string {
  return `sha256=${createHmac("sha256", appSecret).update(body).digest("hex")}`;
}

/** Constant-time string comparison; different lengths are simply unequal. */
function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Markdown in WhatsApp's own markup: single-star bold, single-tilde strike, headings as bold lines. */
export function toWhatsApp(md: string): string {
  return md
    .replace(/^#{1,6}\s+(.+)$/gm, "*$1*")
    .replace(/\*\*(.+?)\*\*/g, "*$1*")
    .replace(/__(.+?)__/g, "*$1*")
    .replace(/~~(.+?)~~/g, "~$1~");
}

const FILE_KINDS = ["image", "document", "audio", "video", "sticker"] as const;

/** One webhook body's messages for this phone number as events. Statuses and other numbers are skipped. */
export function whatsappInbound(body: unknown, phoneNumberId: string): BridgeInput[] {
  const out: BridgeInput[] = [];
  for (const entry of arr(rec(body).entry)) {
    for (const change of arr(rec(entry).changes)) {
      const value = rec(rec(change).value);
      if (str(rec(value.metadata).phone_number_id) !== phoneNumberId) continue;
      const names = new Map<string, string>();
      for (const c of arr(value.contacts)) {
        const id = str(rec(c).wa_id);
        const name = str(rec(rec(c).profile).name);
        if (id && name) names.set(id, name);
      }
      for (const raw of arr(value.messages)) {
        const event = toEvent(rec(raw), names);
        if (event) out.push(event);
      }
    }
  }
  return out;
}

function toEvent(m: Json, names: Map<string, string>): BridgeInput | undefined {
  const from = str(m.from);
  const id = str(m.id);
  if (!from || !id) return undefined;
  const ts = Number(m.timestamp);
  const at = Number.isFinite(ts) && ts > 0 ? ts * 1000 : Date.now();
  const type = str(m.type);
  const replyTo = str(rec(m.context).id);
  if (type === "interactive" || type === "button") {
    const reply = type === "button" ? rec(m.button) : rec(rec(m.interactive).button_reply);
    const payload = type === "button" ? str(reply.payload) : str(reply.id);
    if (!payload) return undefined;
    return {
      kind: "button",
      id,
      chatId: from,
      userId: from,
      payload,
      ...(replyTo ? { message: { chatId: from, id: replyTo } } : {}),
      at,
    };
  }
  let text = type === "text" ? (str(rec(m.text).body) ?? "") : "";
  const files: BridgeFile[] = [];
  for (const kind of FILE_KINDS) {
    if (type !== kind) continue;
    const media = rec(m[kind]);
    const mediaId = str(media.id);
    if (!mediaId) continue;
    const contentType = str(media.mime_type);
    const ext = contentType?.split("/")[1]?.split(";")[0] ?? "bin";
    files.push({
      id: mediaId,
      name: str(media.filename) ?? `${kind}.${ext}`,
      // The webhook doesn't say how big a file is; the download finds out.
      size: 0,
      ...(contentType ? { contentType } : {}),
    });
    text = str(media.caption) ?? "";
  }
  if (text === "" && files.length === 0) return undefined; // reactions, locations, contacts, unsupported types
  const userName = names.get(from);
  return {
    kind: "message",
    id,
    chatId: from,
    userId: from,
    ...(userName ? { userName, chatName: userName } : {}),
    text,
    ...(files.length > 0 ? { files } : {}),
    at,
  };
}

/** Throughput codes Meta answers when a business sends too fast. */
const SLOW_DOWN = new Set([4, 80007, 130429, 131056]);
/** "Re-engagement message": more than 24 hours since the person last wrote. */
const RE_ENGAGEMENT = 131047;

/** One Graph API call; the token is a header, so it never goes into a message. */
async function graph(
  opts: Required<Omit<WhatsAppOptions, "publicUrl">>,
  token: string,
  path: string,
  init: { method?: string; json?: Json; form?: FormData },
  signal: AbortSignal,
): Promise<Json> {
  const res = await opts.fetch(`${opts.apiBase}/${path}`, {
    method: init.method ?? (init.json || init.form ? "POST" : "GET"),
    headers: {
      authorization: `Bearer ${token}`,
      ...(init.json ? { "content-type": "application/json" } : {}),
    },
    ...(init.json ? { body: JSON.stringify(init.json) } : init.form ? { body: init.form } : {}),
    signal,
  });
  let json: Json = {};
  try {
    json = rec(await res.json());
  } catch {
    // Not JSON (a proxy's error page); the status says what happened.
  }
  if (res.ok && json.error === undefined) return json;
  const error = rec(json.error);
  const code = typeof error.code === "number" ? error.code : 0;
  const message = str(error.message) ?? `HTTP ${res.status}`;
  if (res.status === 429 || SLOW_DOWN.has(code)) {
    const after = Number(res.headers.get("retry-after"));
    throw new RetryAfterError(Number.isFinite(after) && after > 0 ? after * 1000 : code === 131056 ? 6_000 : 1_000);
  }
  if (code === RE_ENGAGEMENT) throw new WindowClosedError();
  if (code === 190 || res.status === 401) throw new BridgeAuthError("WhatsApp refused the access token.");
  throw new BridgeError(`WhatsApp couldn't do that (${message}).`);
}

interface WindowState {
  lastIn: Record<string, number>;
}

function readState(v: unknown): WindowState {
  const lastIn: Record<string, number> = {};
  for (const [k, t] of Object.entries(rec(rec(v).lastIn))) if (typeof t === "number") lastIn[k] = t;
  return { lastIn };
}

export class WhatsAppAdapter implements BridgeAdapter {
  readonly limits = WHATSAPP_LIMITS;
  private readonly bridgeId: string;
  private readonly opts: Required<Omit<WhatsAppOptions, "publicUrl">>;
  private readonly publicUrl: string | undefined;
  private readonly token: string;
  private readonly appSecret: string;
  private readonly phoneNumberId: string;
  private readonly verifyToken: string;
  private readonly template: string | undefined;
  private readonly templateLanguage: string;
  private readonly host: AdapterHost | undefined;
  private readonly lastIn: Map<string, number>;
  // Set while the connection is open: where webhook events go, and the signal that stops side calls.
  private onEvent: ((event: BridgeEvent) => void) | undefined;
  private signal: AbortSignal | undefined;

  constructor(
    bridge: Bridge,
    secrets: Readonly<Record<string, string>>,
    opts: WhatsAppOptions,
    host: AdapterHost | undefined,
  ) {
    this.bridgeId = bridge.id;
    this.opts = withDefaults(opts);
    this.publicUrl = host?.publicUrl ?? opts.publicUrl;
    this.token = secrets.accessToken ?? "";
    this.appSecret = secrets.appSecret ?? "";
    const config = bridge.config ?? {};
    this.phoneNumberId = config.phoneNumberId ?? "";
    this.verifyToken = config.verifyToken ?? "";
    this.template = str(config.template);
    this.templateLanguage = str(config.templateLanguage) ?? "en_US";
    this.host = host;
    this.lastIn = new Map(Object.entries(readState(host?.state.get()).lastIn));
  }

  /** Whether the chat's 24-hour window is open now. */
  windowOpen(chatId: string): boolean {
    const t = this.lastIn.get(chatId);
    return t !== undefined && this.opts.now() - t < WINDOW_MS;
  }

  async connect(signal: AbortSignal, onEvent: (event: BridgeEvent) => void): Promise<void> {
    if (signal.aborted) return;
    // No public https address: nothing can arrive, and retrying won't change that.
    if (!isHttps(this.publicUrl)) throw new BridgeAuthError(NEEDS_PUBLIC_URL);
    if (!this.token || !this.appSecret || !this.phoneNumberId || !this.verifyToken) {
      throw new BridgeAuthError("The WhatsApp bridge needs its phone number ID, tokens and app secret.");
    }
    // Refused credentials show at once instead of on the first reply.
    try {
      await graph(this.opts, this.token, encodeURIComponent(this.phoneNumberId), {}, signal);
    } catch (err) {
      if (signal.aborted) return;
      throw err;
    }
    if (signal.aborted) return;
    this.onEvent = onEvent;
    this.signal = signal;
    onEvent({ kind: "ready" });
    await new Promise<void>((resolve) => {
      signal.addEventListener(
        "abort",
        () => {
          if (this.onEvent === onEvent) {
            this.onEvent = undefined;
            this.signal = undefined;
          }
          resolve();
        },
        { once: true },
      );
    });
  }

  /** GET is Meta's set-up handshake; POST carries messages, signed with the app secret. */
  async webhook(req: WebhookRequest): Promise<WebhookAnswer> {
    if (req.method === "GET") {
      const ok =
        req.query["hub.mode"] === "subscribe" &&
        this.verifyToken !== "" &&
        sameText(req.query["hub.verify_token"] ?? "", this.verifyToken);
      return ok
        ? { status: 200, text: req.query["hub.challenge"] ?? "" }
        : { status: 403, body: { error: "Forbidden" } };
    }
    const onEvent = this.onEvent;
    // Meta retries what isn't answered 200, so a message sent while the bridge reconnects still arrives.
    if (!onEvent) return { status: 503, body: { error: "This bridge isn't running." } };
    const given = req.headers["x-hub-signature-256"] ?? "";
    if (!this.appSecret || !sameText(given, whatsappSignature(req.body, this.appSecret))) {
      console.warn(`Refused a WhatsApp webhook for bridge ${this.bridgeId}: bad signature.`);
      return { status: 401, body: { error: "Unauthorized" } };
    }
    let body: unknown;
    try {
      body = JSON.parse(Buffer.from(req.body).toString("utf8"));
    } catch {
      return { status: 400, body: { error: "Expected JSON." } };
    }
    const events = whatsappInbound(body, this.phoneNumberId);
    if (events.length > 0) {
      // The window opens before the core sees the event, so held replies can go out first.
      for (const e of events) this.lastIn.set(e.chatId, Math.max(this.lastIn.get(e.chatId) ?? 0, this.opts.now()));
      this.saveWindows();
    }
    for (const e of events) {
      onEvent(e);
      if (e.kind === "message") this.markRead(e.id);
    }
    return { status: 200 };
  }

  async send(chatId: string, message: OutMessage, signal: AbortSignal): Promise<MessageRef> {
    // Outside the window only the template may go, and only through windowNotice.
    if (!this.windowOpen(chatId)) throw new WindowClosedError();
    const files = await this.checkFiles(message);
    const text = toWhatsApp(message.text);
    const pieces = text.trim() === "" ? [] : splitText(text, this.limits.textLength);
    const buttons = message.buttons ?? [];
    let ref: MessageRef | undefined;
    for (const [i, piece] of pieces.entries()) {
      const last = i === pieces.length - 1;
      const interactive = last && buttons.length > 0 && piece.length <= INTERACTIVE_BODY;
      const body: Json = interactive
        ? {
            type: "interactive",
            interactive: {
              type: "button",
              body: { text: piece },
              action: {
                buttons: buttons.map((b) => ({ type: "reply", reply: { id: b.payload, title: b.label } })),
              },
            },
          }
        : { type: "text", text: { body: piece, preview_url: false } };
      ref = await this.post(chatId, body, signal);
    }
    for (const f of files) {
      const form = new FormData();
      form.set("messaging_product", "whatsapp");
      form.set("type", f.type);
      form.set("file", new Blob([await readFile(f.path)], { type: f.type }), f.name);
      const media = str(
        (await graph(this.opts, this.token, `${encodeURIComponent(this.phoneNumberId)}/media`, { form }, signal)).id,
      );
      if (!media) throw new BridgeError(`WhatsApp didn't take ${f.name}.`);
      const sent = f.image
        ? { type: "image", image: { id: media } }
        : { type: "document", document: { id: media, filename: f.name } };
      ref = await this.post(chatId, sent, signal);
    }
    if (!ref) throw new BridgeError("There was nothing to send.");
    return ref;
  }

  async edit(): Promise<void> {
    throw new BridgeError("WhatsApp can't edit sent messages.");
  }

  /** The approved template, the only thing WhatsApp takes outside the window. */
  async windowNotice(chatId: string, signal: AbortSignal): Promise<void> {
    if (!this.template) throw new BridgeError(NEEDS_TEMPLATE);
    await this.post(
      chatId,
      { type: "template", template: { name: this.template, language: { code: this.templateLanguage } } },
      signal,
    );
  }

  /** A media ID resolves to a short-lived address, fetched with the token. */
  async download(file: BridgeFile, signal: AbortSignal): Promise<Uint8Array> {
    const info = await graph(this.opts, this.token, encodeURIComponent(file.id), {}, signal);
    const url = str(info.url);
    if (!url) throw new BridgeError(`WhatsApp didn't give a download address for ${file.name}.`);
    if (typeof info.file_size === "number" && info.file_size > this.limits.fileBytes) {
      throw new BridgeError(`${file.name} is too big (over 20 MB).`);
    }
    const res = await this.opts.fetch(url, { headers: { authorization: `Bearer ${this.token}` }, signal });
    if (res.status === 429) throw new RetryAfterError(1000);
    if (!res.ok) throw new BridgeError(`WhatsApp didn't hand over ${file.name} (${res.status}).`);
    return new Uint8Array(await res.arrayBuffer());
  }

  private async post(chatId: string, message: Json, signal: AbortSignal): Promise<MessageRef> {
    const sent = await graph(
      this.opts,
      this.token,
      `${encodeURIComponent(this.phoneNumberId)}/messages`,
      { json: { messaging_product: "whatsapp", recipient_type: "individual", to: chatId, ...message } },
      signal,
    );
    const id = str(rec(arr(sent.messages)[0]).id);
    if (!id) throw new BridgeError("WhatsApp didn't say which message it sent.");
    return { chatId, id };
  }

  /** Blue ticks and "typing…" while the bot works; WhatsApp clears the indicator when the reply goes out. */
  private markRead(messageId: string): void {
    const signal = this.signal;
    if (!signal) return;
    graph(
      this.opts,
      this.token,
      `${encodeURIComponent(this.phoneNumberId)}/messages`,
      {
        json: {
          messaging_product: "whatsapp",
          status: "read",
          message_id: messageId,
          typing_indicator: { type: "text" },
        },
      },
      signal,
    ).catch((err: unknown) => {
      if (!signal.aborted) console.warn(`Couldn't mark a WhatsApp message read: ${String(err)}`);
    });
  }

  private saveWindows(): void {
    const cutoff = this.opts.now() - WINDOW_MS;
    const open = [...this.lastIn].filter(([, t]) => t > cutoff).sort((a, b) => b[1] - a[1]);
    this.lastIn.clear();
    for (const [k, t] of open.slice(0, MAX_CHATS)) this.lastIn.set(k, t);
    try {
      this.host?.state.set({ lastIn: Object.fromEntries(this.lastIn) } satisfies WindowState);
    } catch (err) {
      // Kept in memory; a restart would only forget which windows are open.
      console.warn(`Couldn't save WhatsApp window times for bridge ${this.bridgeId}: ${String(err)}`);
    }
  }

  /** Refuses the whole message before sending anything when a file is missing or too big. */
  private async checkFiles(
    message: OutMessage,
  ): Promise<{ name: string; path: string; type: string; image: boolean }[]> {
    const out: { name: string; path: string; type: string; image: boolean }[] = [];
    for (const f of message.files ?? []) {
      const name = f.name || basename(f.path);
      const size = (await stat(f.path)).size;
      if (size > this.limits.fileBytes) throw new BridgeError(`${name} is too big for WhatsApp (over 20 MB).`);
      const imageType = IMAGE_TYPES[extname(name).toLowerCase()];
      const image = imageType !== undefined && size <= IMAGE_BYTES;
      out.push({ name, path: f.path, type: image && imageType ? imageType : "application/octet-stream", image });
    }
    return out;
  }
}

function withDefaults(opts: WhatsAppOptions): Required<Omit<WhatsAppOptions, "publicUrl">> {
  return { apiBase: opts.apiBase ?? GRAPH_API, fetch: opts.fetch ?? fetch, now: opts.now ?? Date.now };
}

/** The WhatsApp kind: a Cloud API phone number, its access token and app secret, and a webhook. */
export function whatsappFactory(opts: WhatsAppOptions): AdapterFactory {
  const o = withDefaults(opts);
  return {
    kind: "whatsapp",
    secretNames: ["accessToken", "appSecret"],
    fields: FIELDS,
    webhook: true,
    async check(secrets, signal, config) {
      if (!isHttps(opts.publicUrl)) throw new BridgeError(NEEDS_PUBLIC_URL);
      const token = secrets.accessToken ?? "";
      const phone = config?.phoneNumberId ?? "";
      if (!token) throw new BridgeAuthError("WhatsApp needs an access token.");
      if (!phone) throw new BridgeError("WhatsApp needs the phone number ID.");
      const info = await graph(
        o,
        token,
        `${encodeURIComponent(phone)}?fields=display_phone_number,verified_name`,
        {},
        signal,
      );
      const name = str(info.verified_name);
      const number = str(info.display_phone_number);
      return { account: name && number ? `${name} (${number})` : (number ?? name ?? `WhatsApp ${phone}`) };
    },
    create: (bridge, secrets, host) => new WhatsAppAdapter(bridge, secrets, { ...opts, ...o }, host),
  };
}
