// Telegram bridge adapter (#323): Bot API long polling (getUpdates with an offset) for events, fetch for replies.
import { readFile, stat } from "node:fs/promises";
import { basename, extname } from "node:path";
import type { Bridge, BridgeEvent, BridgeFile, BridgeInput, BridgeLimits, MessageRef, OutMessage } from "../types.ts";
import { type AdapterFactory, type BridgeAdapter, BridgeAuthError, BridgeError, RetryAfterError } from "./adapter.ts";
import { fromApp, toMarkup } from "./markup.ts";

export const TELEGRAM_API = "https://api.telegram.org";

/** How long one getUpdates call waits for news (TRD §9). */
export const POLL_SECONDS = 50;

export const TELEGRAM_LIMITS: BridgeLimits = {
  textLength: 4_096,
  // FR-MSG-5: Telegram rate-limits edits harder than Slack.
  editIntervalMs: 1_500,
  canEdit: true,
  // FR-MSG-4 caps files at 20 MB; the Bot API takes up to 50 MB.
  fileBytes: 20 * 1024 * 1024,
};

/** Photos sent with sendPhoto must be under 10 MB; bigger images go as documents. */
const PHOTO_BYTES = 10 * 1024 * 1024;
const PHOTO_TYPES = new Set([".jpg", ".jpeg", ".png", ".gif", ".webp"]);
/** callback_data is at most 64 bytes. */
const CALLBACK_BYTES = 64;

export interface TelegramOptions {
  /** The Bot API base, for tests. */
  apiBase?: string;
  fetch?: typeof fetch;
  /** getUpdates' long-poll timeout in seconds, for tests. */
  pollSeconds?: number;
}

type Json = Record<string, unknown>;

const rec = (v: unknown): Json => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);
/** Telegram ids are numbers; the core's are strings. */
const idOf = (v: unknown): string | undefined =>
  typeof v === "number" && Number.isFinite(v) ? String(v) : typeof v === "string" && v !== "" ? v : undefined;
const secondsMs = (v: unknown): number => (typeof v === "number" && v > 0 ? v * 1000 : Date.now());

/** One row of inline buttons; each press comes back as a callback query carrying the payload. */
export function telegramKeyboard(message: OutMessage): Json {
  const row = (message.buttons ?? []).map((b) => {
    if (Buffer.byteLength(b.payload) > CALLBACK_BYTES) {
      throw new BridgeError("A button's id is too long for Telegram (64 bytes at most).");
    }
    return { text: b.label, callback_data: b.payload };
  });
  return { inline_keyboard: row.length > 0 ? [row] : [] };
}

function filesOf(m: Json): BridgeFile[] {
  const out: BridgeFile[] = [];
  const add = (f: Json, fallbackName: string) => {
    const id = str(f.file_id);
    if (!id) return;
    const type = str(f.mime_type);
    out.push({
      id,
      name: str(f.file_name) ?? fallbackName,
      size: typeof f.file_size === "number" ? f.file_size : 0,
      ...(type ? { contentType: type } : {}),
    });
  };
  // A photo comes in several sizes, smallest first: the largest is the one worth reading.
  const photos = Array.isArray(m.photo) ? m.photo : [];
  const photo = photos.at(-1);
  if (photo !== undefined) add({ ...rec(photo), mime_type: "image/jpeg" }, "photo.jpg");
  if (m.document !== undefined) add(rec(m.document), "document");
  if (m.video !== undefined) add(rec(m.video), "video.mp4");
  if (m.audio !== undefined) add(rec(m.audio), "audio");
  if (m.voice !== undefined) add(rec(m.voice), "voice.ogg");
  return out;
}

/** Turns one update into events. Bots (this one included) are skipped; the core does all other filtering. */
export function telegramInbound(update: Json): BridgeInput[] {
  const cq = rec(update.callback_query);
  if (update.callback_query !== undefined) {
    const message = rec(cq.message);
    const chatId = idOf(rec(message.chat).id);
    const userId = idOf(rec(cq.from).id);
    const id = str(cq.id);
    const payload = str(cq.data);
    const messageId = idOf(message.message_id);
    if (!chatId || !userId || !id || !payload) return [];
    return [
      {
        kind: "button",
        id,
        chatId,
        userId,
        payload,
        ...(messageId ? { message: { chatId, id: messageId } } : {}),
        at: Date.now(),
      },
    ];
  }
  const edited = update.edited_message !== undefined;
  const m = rec(edited ? update.edited_message : update.message);
  const from = rec(m.from);
  const chat = rec(m.chat);
  const chatId = idOf(chat.id);
  const userId = idOf(from.id);
  const messageId = idOf(m.message_id);
  if (!chatId || !userId || !messageId || from.is_bot === true) return [];
  const text = fromApp("telegram", str(m.text) ?? str(m.caption) ?? "");
  if (edited) {
    const editDate = typeof m.edit_date === "number" ? m.edit_date : undefined;
    return [
      {
        kind: "edit",
        id: `${messageId}@${editDate ?? ""}`,
        messageId,
        chatId,
        userId,
        text,
        at: editDate === undefined ? Date.now() : editDate * 1000,
      },
    ];
  }
  const files = filesOf(m);
  if (text === "" && files.length === 0) return []; // joins, pins, stickers and other service messages
  const userName = str(from.username) ?? str(from.first_name);
  const chatName = str(chat.title) ?? str(chat.username) ?? str(chat.first_name);
  const thread = m.is_topic_message === true ? idOf(m.message_thread_id) : undefined;
  return [
    {
      kind: "message",
      id: messageId,
      chatId,
      userId,
      ...(userName ? { userName } : {}),
      ...(chatName ? { chatName } : {}),
      text,
      ...(files.length > 0 ? { files } : {}),
      ...(thread ? { replyThread: thread } : {}),
      at: secondsMs(m.date),
    },
  ];
}

/** One Bot API call, JSON or multipart. The token is in the address, so it never goes into a message. */
async function telegramCall(
  opts: Required<TelegramOptions>,
  token: string,
  method: string,
  body: Json | FormData,
  signal: AbortSignal,
): Promise<unknown> {
  const form = body instanceof FormData;
  const res = await opts.fetch(`${opts.apiBase}/bot${token}/${method}`, {
    method: "POST",
    ...(form ? {} : { headers: { "content-type": "application/json" } }),
    body: form ? body : JSON.stringify(body),
    signal,
  });
  let json: Json = {};
  try {
    json = rec(await res.json());
  } catch {
    // An answer that isn't JSON (a proxy's error page); the status below says what happened.
  }
  if (json.ok === true) return json.result;
  const code = typeof json.error_code === "number" ? json.error_code : res.status;
  const description = str(json.description) ?? `HTTP ${res.status}`;
  if (code === 429) {
    const after = rec(json.parameters).retry_after;
    throw new RetryAfterError(typeof after === "number" ? after * 1000 : 1000);
  }
  // A wrong or revoked token answers 401, and a malformed one 404.
  if (code === 401 || code === 404) throw new BridgeAuthError("Telegram refused the bot token.");
  if (code === 409) {
    throw new BridgeError(
      "Another program is reading this bot's updates (or it has a webhook). Stop it, or remove the webhook.",
    );
  }
  throw new BridgeError(`Telegram couldn't do ${method} (${description}).`);
}

export class TelegramAdapter implements BridgeAdapter {
  readonly limits = TELEGRAM_LIMITS;
  private readonly opts: Required<TelegramOptions>;
  private readonly token: string;
  /**
   * The next update to ask for. Passing it confirms every earlier one, so Telegram itself remembers the position:
   * a new adapter (after a restart) starts from the first unconfirmed update.
   */
  private offset: number | undefined;

  constructor(secrets: Readonly<Record<string, string>>, opts: TelegramOptions = {}) {
    this.opts = withDefaults(opts);
    this.token = secrets.botToken ?? "";
  }

  /** The offset the next poll asks for, for tests. */
  get position(): number | undefined {
    return this.offset;
  }

  async connect(signal: AbortSignal, onEvent: (event: BridgeEvent) => void): Promise<void> {
    if (!this.token) throw new BridgeAuthError("The Telegram bridge needs a bot token.");
    let first = true;
    while (!signal.aborted) {
      let updates: unknown;
      try {
        updates = await telegramCall(
          this.opts,
          this.token,
          "getUpdates",
          {
            ...(this.offset === undefined ? {} : { offset: this.offset }),
            // The first poll returns at once, so the bridge shows as connected without a 50 s wait.
            timeout: first ? 0 : this.opts.pollSeconds,
            allowed_updates: ["message", "edited_message", "callback_query"],
          },
          signal,
        );
      } catch (err) {
        if (signal.aborted) return;
        throw err;
      }
      if (first) {
        first = false;
        onEvent({ kind: "ready" });
      }
      for (const u of Array.isArray(updates) ? updates : []) {
        const update = rec(u);
        const updateId = update.update_id;
        if (typeof updateId !== "number") continue;
        for (const event of telegramInbound(update)) {
          onEvent(event);
          if (event.kind === "button") this.answerCallback(event.id, signal);
        }
        this.offset = Math.max(this.offset ?? 0, updateId + 1);
      }
    }
  }

  async send(chatId: string, message: OutMessage, signal: AbortSignal): Promise<MessageRef> {
    const files = await this.checkFiles(message);
    const thread = threadParam(message.replyThread);
    const sent = rec(
      await telegramCall(
        this.opts,
        this.token,
        "sendMessage",
        {
          chat_id: chatId,
          text: toMarkup("telegram", message.text),
          parse_mode: "HTML",
          ...thread,
          ...(message.buttons?.length ? { reply_markup: telegramKeyboard(message) } : {}),
        },
        signal,
      ),
    );
    const id = idOf(sent.message_id);
    if (!id) throw new BridgeError("Telegram didn't say which message it posted.");
    for (const f of files) {
      const photo = f.size <= PHOTO_BYTES && PHOTO_TYPES.has(extname(f.name).toLowerCase());
      const form = new FormData();
      form.set("chat_id", chatId);
      if (thread.message_thread_id !== undefined) form.set("message_thread_id", String(thread.message_thread_id));
      form.set(photo ? "photo" : "document", new Blob([await readFile(f.path)]), f.name);
      await telegramCall(this.opts, this.token, photo ? "sendPhoto" : "sendDocument", form, signal);
    }
    return { chatId, id };
  }

  async edit(ref: MessageRef, message: OutMessage, signal: AbortSignal): Promise<void> {
    try {
      await telegramCall(
        this.opts,
        this.token,
        "editMessageText",
        {
          chat_id: ref.chatId,
          message_id: Number(ref.id),
          text: toMarkup("telegram", message.text),
          parse_mode: "HTML",
          // An empty keyboard takes the buttons away once the approval is answered.
          reply_markup: telegramKeyboard(message),
        },
        signal,
      );
    } catch (err) {
      // A final edit with the same text as the last streamed one: the message already says it.
      if (err instanceof BridgeError && err.message.includes("message is not modified")) return;
      throw err;
    }
  }

  /** Fetches a file someone sent: getFile gives its path, which is read from the Bot API's file address. */
  async download(file: BridgeFile, signal: AbortSignal): Promise<Uint8Array> {
    const path = str(rec(await telegramCall(this.opts, this.token, "getFile", { file_id: file.id }, signal)).file_path);
    if (!path) throw new BridgeError(`Telegram didn't give a download address for ${file.name}.`);
    const res = await this.opts.fetch(`${this.opts.apiBase}/file/bot${this.token}/${path}`, { signal });
    if (res.status === 429) throw new RetryAfterError(1000);
    // The address holds the token, so it's left out of the message.
    if (!res.ok) throw new BridgeError(`Telegram didn't hand over ${file.name} (${res.status}).`);
    return new Uint8Array(await res.arrayBuffer());
  }

  /** Stops the button's spinner in the person's app; the answer itself is posted by the core. */
  private answerCallback(id: string, signal: AbortSignal): void {
    telegramCall(this.opts, this.token, "answerCallbackQuery", { callback_query_id: id }, signal).catch(
      (err: unknown) => {
        if (!signal.aborted) console.warn(`Couldn't answer a Telegram button press: ${String(err)}`);
      },
    );
  }

  /** Refuses the whole message before posting anything when a file is missing or too big. */
  private async checkFiles(message: OutMessage): Promise<{ name: string; path: string; size: number }[]> {
    const out: { name: string; path: string; size: number }[] = [];
    for (const f of message.files ?? []) {
      const name = f.name || basename(f.path);
      const size = (await stat(f.path)).size;
      if (size > this.limits.fileBytes) throw new BridgeError(`${name} is too big for Telegram (over 20 MB).`);
      out.push({ name, path: f.path, size });
    }
    return out;
  }
}

/** A forum topic's thread id, when the reply goes into one. */
function threadParam(replyThread: string | undefined): { message_thread_id?: number } {
  const n = Number(replyThread);
  return replyThread !== undefined && Number.isInteger(n) ? { message_thread_id: n } : {};
}

function withDefaults(opts: TelegramOptions): Required<TelegramOptions> {
  return {
    apiBase: opts.apiBase ?? TELEGRAM_API,
    fetch: opts.fetch ?? fetch,
    pollSeconds: opts.pollSeconds ?? POLL_SECONDS,
  };
}

/** The Telegram kind: one bot token from @BotFather. */
export function telegramFactory(opts: TelegramOptions = {}): AdapterFactory {
  const o = withDefaults(opts);
  return {
    kind: "telegram",
    secretNames: ["botToken"],
    async check(secrets, signal) {
      const token = secrets.botToken ?? "";
      if (!token) throw new BridgeAuthError("Telegram needs a bot token from @BotFather.");
      const me = rec(await telegramCall(o, token, "getMe", {}, signal));
      const username = str(me.username);
      return { account: username ? `@${username}` : (str(me.first_name) ?? "Telegram bot") };
    },
    create: (_bridge: Bridge, secrets) => new TelegramAdapter(secrets, o),
  };
}
