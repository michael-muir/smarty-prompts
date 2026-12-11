// Slack bridge adapter (#322): Socket Mode over Node's WebSocket for events, the Web API over fetch for replies.
import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";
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
import { type AdapterFactory, type BridgeAdapter, BridgeAuthError, BridgeError, RetryAfterError } from "./adapter.ts";
import { fromApp, toMarkup } from "./markup.ts";

export const SLACK_API = "https://slack.com/api";

export const SLACK_LIMITS: BridgeLimits = {
  textLength: 40_000,
  editIntervalMs: 1_000,
  canEdit: true,
  // FR-MSG-4 caps files at 20 MB whatever the app allows.
  fileBytes: 20 * 1024 * 1024,
};

/** Slack's error codes that mean the token itself is no good: retrying won't help. */
const AUTH_ERRORS = new Set([
  "invalid_auth",
  "not_authed",
  "token_revoked",
  "token_expired",
  "account_inactive",
  "no_permission",
  "missing_scope",
  "not_allowed_token_type",
]);

/** A Block Kit section holds at most 3,000 characters; a message at most 50 blocks. */
const SECTION_CHARS = 3_000;
const MAX_SECTIONS = 45;

export interface SlackOptions {
  /** The Web API base, for tests. */
  apiBase?: string;
  fetch?: typeof fetch;
}

type Json = Record<string, unknown>;

const rec = (v: unknown): Json => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Slack's `ts` ("1712345678.000200") as milliseconds. */
const tsMs = (ts: string | undefined): number => {
  const n = Number(ts);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 1000) : Date.now();
};

/** Block Kit for a message with buttons: the text in sections, then one row of buttons. */
export function slackBlocks(message: OutMessage): Json[] {
  const text = toMarkup("slack", message.text);
  const blocks: Json[] = [];
  for (let i = 0; i < text.length && blocks.length < MAX_SECTIONS; i += SECTION_CHARS) {
    blocks.push({ type: "section", text: { type: "mrkdwn", text: text.slice(i, i + SECTION_CHARS) } });
  }
  const buttons = (message.buttons ?? []).slice(0, 25).map((b) => ({
    type: "button",
    text: { type: "plain_text", text: b.label.slice(0, 75) },
    action_id: b.payload,
    value: b.payload,
    ...(b.style ? { style: b.style } : {}),
  }));
  if (buttons.length > 0) blocks.push({ type: "actions", elements: buttons });
  return blocks;
}

/**
 * Turns one Socket Mode envelope into events. Messages from bots (our own replies and their edits included) are
 * skipped so the bridge never answers itself; everything else is handed to the core, which does the filtering.
 */
export function slackInbound(envelopeType: string, payload: Json): BridgeInput[] {
  if (envelopeType === "events_api") {
    const e = rec(payload.event);
    if (e.type !== "message") return [];
    const chatId = str(e.channel);
    if (!chatId) return [];
    const subtype = str(e.subtype);
    if (subtype === "message_changed") {
      const m = rec(e.message);
      const prev = rec(e.previous_message);
      const ts = str(m.ts);
      const userId = str(m.user);
      if (!ts || !userId || m.bot_id !== undefined) return [];
      // An unfurl also arrives as a change; only a change of the text is an edit.
      if (prev.text !== undefined && prev.text === m.text) return [];
      const editTs = str(rec(m.edited).ts) ?? str(e.event_ts) ?? str(e.ts);
      return [
        {
          kind: "edit",
          id: `${ts}@${editTs ?? ""}`,
          messageId: ts,
          chatId,
          userId,
          text: fromApp("slack", typeof m.text === "string" ? m.text : ""),
          at: tsMs(editTs),
        },
      ];
    }
    if (subtype === "message_deleted") {
      const ts = str(e.deleted_ts);
      const prev = rec(e.previous_message);
      if (!ts || prev.bot_id !== undefined) return [];
      return [
        { kind: "delete", id: `${ts}@deleted`, messageId: ts, chatId, userId: str(prev.user), at: tsMs(str(e.ts)) },
      ];
    }
    // Plain messages and messages with files; joins, topics, bot posts and the rest are not people talking.
    if (subtype !== undefined && subtype !== "file_share" && subtype !== "thread_broadcast") return [];
    const ts = str(e.ts);
    const userId = str(e.user);
    if (!ts || !userId || e.bot_id !== undefined) return [];
    const files = arr(e.files).flatMap((f) => {
      const r = rec(f);
      const id = str(r.id);
      return id
        ? [
            {
              id,
              name: str(r.name) ?? str(r.title) ?? id,
              size: typeof r.size === "number" ? r.size : 0,
              ...(str(r.mimetype) ? { contentType: str(r.mimetype) } : {}),
            },
          ]
        : [];
    });
    const thread = str(e.thread_ts);
    return [
      {
        kind: "message",
        id: ts,
        chatId,
        userId,
        text: fromApp("slack", typeof e.text === "string" ? e.text : ""),
        ...(files.length > 0 ? { files } : {}),
        ...(thread ? { replyThread: thread } : {}),
        at: tsMs(ts),
      },
    ];
  }
  if (envelopeType === "interactive" && payload.type === "block_actions") {
    const userId = str(rec(payload.user).id);
    const container = rec(payload.container);
    const chatId = str(rec(payload.channel).id) ?? str(container.channel_id);
    if (!userId || !chatId) return [];
    const messageTs = str(rec(payload.message).ts) ?? str(container.message_ts);
    return arr(payload.actions).flatMap((a): BridgeInput[] => {
      const action = rec(a);
      const value = str(action.value) ?? str(action.action_id);
      const actionTs = str(action.action_ts);
      if (!value) return [];
      return [
        {
          kind: "button",
          id: `${str(payload.trigger_id) ?? messageTs ?? ""}:${actionTs ?? value}`,
          chatId,
          userId,
          payload: value,
          ...(messageTs ? { message: { chatId, id: messageTs } } : {}),
          at: tsMs(actionTs),
        },
      ];
    });
  }
  return [];
}

/** A group DM's generated name ("mpdm-ana--bo-1") as the people in it ("ana, bo"). */
export function groupDmName(name: string): string {
  return name
    .replace(/^mpdm-/, "")
    .replace(/-\d+$/, "")
    .split("--")
    .join(", ");
}

/** Seconds in a Retry-After header as milliseconds; one second when it's missing or odd. */
function retryAfterMs(header: string | null): number {
  const n = Number(header);
  return Number.isFinite(n) && n >= 0 ? n * 1000 : 1000;
}

/** One Web API call. Form-encoded, which every method accepts; objects go as JSON strings, as Slack expects. */
async function slackCall(
  opts: Required<SlackOptions>,
  method: string,
  token: string,
  params: Json,
  signal: AbortSignal,
): Promise<Json> {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined) body.set(k, typeof v === "string" ? v : JSON.stringify(v));
  }
  const res = await opts.fetch(`${opts.apiBase}/${method}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/x-www-form-urlencoded" },
    body,
    signal,
  });
  if (res.status === 429) throw new RetryAfterError(retryAfterMs(res.headers.get("retry-after")));
  if (!res.ok) throw new BridgeError(`Slack answered ${res.status} to ${method}.`);
  const json = rec(await res.json());
  if (json.ok === true) return json;
  const error = str(json.error) ?? "unknown_error";
  if (error === "ratelimited") throw new RetryAfterError(retryAfterMs(res.headers.get("retry-after")));
  if (AUTH_ERRORS.has(error)) throw new BridgeAuthError(`Slack refused the token (${error}).`);
  throw new BridgeError(`Slack couldn't do ${method} (${error}).`);
}

export class SlackAdapter implements BridgeAdapter {
  readonly limits = SLACK_LIMITS;
  private readonly opts: Required<SlackOptions>;
  private readonly botToken: string;
  private readonly appToken: string;

  constructor(secrets: Readonly<Record<string, string>>, opts: SlackOptions = {}) {
    this.opts = { apiBase: opts.apiBase ?? SLACK_API, fetch: opts.fetch ?? fetch };
    this.botToken = secrets.botToken ?? "";
    this.appToken = secrets.appToken ?? "";
  }

  async connect(signal: AbortSignal, onEvent: (event: BridgeEvent) => void): Promise<void> {
    if (!this.botToken || !this.appToken) throw new BridgeAuthError("The Slack bridge needs a bot and an app token.");
    let url: string | undefined;
    try {
      url = str((await slackCall(this.opts, "apps.connections.open", this.appToken, {}, signal)).url);
    } catch (err) {
      if (signal.aborted) return;
      throw err;
    }
    if (!url) throw new BridgeError("Slack didn't give a connection address.");
    const socketUrl = url;
    await new Promise<void>((resolve, reject) => {
      if (signal.aborted) return resolve();
      const ws = new WebSocket(socketUrl);
      let settled = false;
      const finish = (err?: unknown) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        try {
          ws.close();
        } catch (closeErr) {
          console.warn(`Couldn't close the Slack socket: ${String(closeErr)}`);
        }
        if (err === undefined) resolve();
        else reject(err);
      };
      const onAbort = () => finish();
      signal.addEventListener("abort", onAbort, { once: true });
      ws.addEventListener("message", (ev: MessageEvent) => {
        if (typeof ev.data !== "string") return;
        let frame: Json;
        try {
          frame = rec(JSON.parse(ev.data));
        } catch {
          console.warn("Slack sent a frame that isn't JSON; ignored.");
          return;
        }
        const type = str(frame.type) ?? "";
        // Acknowledge first: an envelope left unacknowledged is sent again, which is how Slack resumes.
        const envelopeId = str(frame.envelope_id);
        if (envelopeId) ws.send(JSON.stringify({ envelope_id: envelopeId }));
        if (type === "hello") return onEvent({ kind: "ready" });
        // Slack asks clients to reconnect (refresh, too many connections…); the core opens a new one.
        if (type === "disconnect") return finish();
        for (const event of slackInbound(type, rec(frame.payload))) onEvent(event);
      });
      ws.addEventListener("close", () => finish());
      ws.addEventListener("error", () => finish(new BridgeError("The connection to Slack dropped.")));
    });
  }

  async send(chatId: string, message: OutMessage, signal: AbortSignal): Promise<MessageRef> {
    const files = await this.checkFiles(message);
    const posted = await slackCall(
      this.opts,
      "chat.postMessage",
      this.botToken,
      {
        channel: chatId,
        text: toMarkup("slack", message.text),
        thread_ts: message.replyThread,
        blocks: message.buttons?.length ? slackBlocks(message) : undefined,
      },
      signal,
    );
    const ts = str(posted.ts);
    if (!ts) throw new BridgeError("Slack didn't say which message it posted.");
    for (const file of files) await this.upload(chatId, file, message.replyThread, signal);
    return { chatId: str(posted.channel) ?? chatId, id: ts };
  }

  /**
   * A chat's name (#356): `#channel`, a DM's person, or a group DM's people. Needs `channels:read`, `groups:read`,
   * `im:read`, `mpim:read` (and `users:read` for DMs). A lookup never stops the bridge: a missing scope or a refused
   * token becomes a plain error, so the core keeps the ID and asks again later.
   */
  async chatInfo(chatId: string, signal: AbortSignal): Promise<ChatInfo> {
    try {
      const info = await slackCall(this.opts, "conversations.info", this.botToken, { channel: chatId }, signal);
      const channel = rec(info.channel);
      if (channel.is_im === true) {
        const user = str(channel.user);
        if (!user) return {};
        const found = rec((await slackCall(this.opts, "users.info", this.botToken, { user }, signal)).user);
        const profile = rec(found.profile);
        const name = str(profile.display_name) ?? str(profile.real_name) ?? str(found.real_name) ?? str(found.name);
        return name ? { name } : {};
      }
      const name = str(channel.name);
      if (!name) return {};
      return { name: channel.is_mpim === true ? groupDmName(name) : `#${name}` };
    } catch (err) {
      if (err instanceof BridgeAuthError) throw new BridgeError(`${err.message} No name for ${chatId}.`);
      throw err;
    }
  }

  async edit(ref: MessageRef, message: OutMessage, signal: AbortSignal): Promise<void> {
    await slackCall(
      this.opts,
      "chat.update",
      this.botToken,
      {
        channel: ref.chatId,
        ts: ref.id,
        text: toMarkup("slack", message.text),
        // An empty list takes the buttons away once the approval is answered.
        blocks: message.buttons?.length ? slackBlocks(message) : [],
      },
      signal,
    );
  }

  /** Fetches a file someone sent: its private download address comes from files.info, read with the bot token. */
  async download(file: BridgeFile, signal: AbortSignal): Promise<Uint8Array> {
    const info = rec((await slackCall(this.opts, "files.info", this.botToken, { file: file.id }, signal)).file);
    const url = str(info.url_private_download) ?? str(info.url_private);
    if (!url) throw new BridgeError(`Slack didn't give a download address for ${file.name}.`);
    const res = await this.opts.fetch(url, { headers: { authorization: `Bearer ${this.botToken}` }, signal });
    if (res.status === 429) throw new RetryAfterError(retryAfterMs(res.headers.get("retry-after")));
    if (!res.ok) throw new BridgeError(`Slack didn't hand over ${file.name} (${res.status}).`);
    return new Uint8Array(await res.arrayBuffer());
  }

  /** Refuses the whole message before posting anything when a file is missing or too big. */
  private async checkFiles(message: OutMessage): Promise<{ name: string; path: string; size: number }[]> {
    const out: { name: string; path: string; size: number }[] = [];
    for (const f of message.files ?? []) {
      const size = (await stat(f.path)).size;
      if (size > this.limits.fileBytes) {
        throw new BridgeError(`${f.name || basename(f.path)} is too big for Slack (over 20 MB).`);
      }
      out.push({ name: f.name || basename(f.path), path: f.path, size });
    }
    return out;
  }

  /** Slack's external upload: ask for an address, send the bytes there, then share the file in the chat. */
  private async upload(
    chatId: string,
    file: { name: string; path: string; size: number },
    thread: string | undefined,
    signal: AbortSignal,
  ): Promise<void> {
    const slot = await slackCall(
      this.opts,
      "files.getUploadURLExternal",
      this.botToken,
      { filename: file.name, length: String(file.size) },
      signal,
    );
    const uploadUrl = str(slot.upload_url);
    const fileId = str(slot.file_id);
    if (!uploadUrl || !fileId) throw new BridgeError("Slack didn't give an upload address.");
    const res = await this.opts.fetch(uploadUrl, { method: "POST", body: await readFile(file.path), signal });
    if (res.status === 429) throw new RetryAfterError(retryAfterMs(res.headers.get("retry-after")));
    if (!res.ok) throw new BridgeError(`Slack didn't take ${file.name} (${res.status}).`);
    await slackCall(
      this.opts,
      "files.completeUploadExternal",
      this.botToken,
      { files: [{ id: fileId, title: file.name }], channel_id: chatId, thread_ts: thread },
      signal,
    );
  }
}

/** The Slack kind: a bot token (xoxb-) for the Web API and an app-level token (xapp-) for Socket Mode. */
export function slackFactory(opts: SlackOptions = {}): AdapterFactory {
  const o: Required<SlackOptions> = { apiBase: opts.apiBase ?? SLACK_API, fetch: opts.fetch ?? fetch };
  return {
    kind: "slack",
    secretNames: ["botToken", "appToken"],
    async check(secrets, signal) {
      const botToken = secrets.botToken ?? "";
      const appToken = secrets.appToken ?? "";
      if (!botToken || !appToken)
        throw new BridgeAuthError("Slack needs a bot token (xoxb-) and an app token (xapp-).");
      const who = await slackCall(o, "auth.test", botToken, {}, signal);
      // Opening a socket address checks the app token and that Socket Mode is on; the address is left unused.
      await slackCall(o, "apps.connections.open", appToken, {}, signal);
      const user = str(who.user);
      const team = str(who.team);
      return { account: user ? `@${user}${team ? ` (${team})` : ""}` : (str(who.user_id) ?? "Slack bot") };
    },
    create: (_bridge: Bridge, secrets) => new SlackAdapter(secrets, o),
  };
}
