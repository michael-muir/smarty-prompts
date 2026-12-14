// The email bridge (#384): a bot's address in a mailbox the owner connected (#280), with an optional plus alias. It
// watches the mailbox through the MailSource loop, takes the mail sent to that address, and hands each email thread
// over as its own chat, keyed by the thread's root Message-ID. Mail is only read, never marked or moved.

import { randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import type { MailDeps } from "../mail/mailboxes.ts";
import { cantSend, sourceFor } from "../mail/mailboxes.ts";
import { type MailReply, type ReplyFile, type Sent, sendReply, simpleHtml } from "../mail/send.ts";
import { MailError, type MailSource, watch } from "../mail/source.ts";
import { messageText } from "../mail/text.ts";
import type {
  Bridge,
  BridgeEvent,
  BridgeField,
  BridgeFile,
  BridgeLimits,
  IgnoredMail,
  Mailbox,
  MailMessage,
  MailSummary,
  MessageRef,
  OutMessage,
} from "../types.ts";
import { type AdapterFactory, type AdapterHost, type BridgeAdapter, BridgeAuthError, BridgeError } from "./adapter.ts";
import { onAllowList } from "./allow.ts";

/** Email has no edits or buttons: one reply when the run is done, approvals as a numbered list. */
export const EMAIL_LIMITS: BridgeLimits = {
  textLength: 100_000,
  editIntervalMs: 0,
  canEdit: false,
  // Most providers take 25 MB per message; base64 makes a file a third bigger.
  fileBytes: 18 * 1024 * 1024,
  buttons: 0,
};

export const EMAIL_FIELDS: readonly BridgeField[] = [
  { name: "mailboxId", label: "Mailbox", secret: false, required: true, hint: "A mailbox from Settings › Mailboxes." },
  {
    name: "alias",
    label: "Alias",
    secret: false,
    required: false,
    hint: "Optional: research gives you+research@example.com. Leave empty to use the whole mailbox.",
  },
];

/** Message-IDs remembered, so mail seen once isn't handed over again after a restart. */
export const MAX_SEEN = 1000;
/** Threads whose last message is remembered, to reply to (#385); the oldest goes first. */
export const MAX_THREADS = 500;
/** Attachments held for the core to download, per bridge; the oldest goes first. */
const MAX_HELD_FILES = 20;

/** The last email of a thread: what a reply answers. */
export interface ThreadRef {
  /** The source's id for it, to reply through the provider's API. */
  sourceId: string;
  messageId: string;
  references: string[];
  subject: string;
  /** Who wrote it: the reply goes to them. */
  from: string;
  threadId?: string;
}

/** What the bridge keeps across restarts, in its `state`. */
export interface EmailState {
  /** Mail from this time on (ms) is looked at. */
  since: number;
  /** Message-IDs already handled, oldest first. */
  seen: string[];
  /** Each thread's last email, by chat id. */
  threads: Record<string, ThreadRef>;
  /** Message-IDs the bridge sent, mapped to their thread, so a reply to one finds its chat (#385). */
  sent?: Record<string, string>;
}

export interface EmailOptions {
  mail: MailDeps;
  /** The mailbox owner key for a bridge's owner (null in local mode), as the mailbox routes use it. */
  ownerKey(ownerId: string | null): string;
  /** For tests: a mailbox's source. */
  source?(m: Mailbox): MailSource;
  now?: () => number;
  /** For tests: the watch loop's poll and sleep. */
  pollMs?: number;
  sleep?(ms: number, signal: AbortSignal): Promise<void>;
  /** For tests: how a reply is sent (#385). */
  send?(m: Mailbox, reply: MailReply, signal: AbortSignal): Promise<Sent>;
}

const ALIAS = /^[a-z0-9._-]{1,40}$/i;
/** The loop guard (#386): at most this many emails per thread in an hour are handed over. */
export const MAX_PER_THREAD_HOUR = 20;
const HOUR_MS = 60 * 60_000;

/**
 * Whether the provider's check said the sender is forged (#386): an explicit `spf=fail`, `dkim=fail` or `dmarc=fail`
 * in Authentication-Results. Softfail, none and neutral pass: many honest senders have them.
 */
export function failedAuth(headers: Readonly<Record<string, string>> | undefined): boolean {
  const results = headers?.["authentication-results"];
  return results !== undefined && /\b(spf|dkim|dmarc)\s*=\s*fail\b/i.test(results);
}

/** An auto-reply, a bulk or list mailing (#386): never answered, so two robots can't write to each other. */
export function autoReply(headers: Readonly<Record<string, string>> | undefined): boolean {
  const auto = headers?.["auto-submitted"]?.trim().toLowerCase();
  if (auto && auto !== "no") return true;
  if (/^(bulk|junk|list|auto_reply)$/i.test(headers?.precedence?.trim() ?? "")) return true;
  return headers?.["list-id"] !== undefined;
}

/** The bot's address: the mailbox's, with `+alias` before the @ when one is set. */
export function botAddress(mailboxAddress: string, alias?: string): string {
  const a = mailboxAddress.trim().toLowerCase();
  const tag = alias?.trim().toLowerCase().replace(/^\+/, "");
  if (!tag) return a;
  const at = a.lastIndexOf("@");
  return at < 0 ? a : `${a.slice(0, at)}+${tag}${a.slice(at)}`;
}

/** The alias setting, checked: letters, digits, dot, dash and underscore. */
export function cleanAlias(alias: string | undefined): string | undefined {
  const tag = alias?.trim().replace(/^\+/, "");
  if (!tag) return undefined;
  if (!ALIAS.test(tag)) throw new BridgeError("The alias can have letters, digits, dots, dashes and underscores.");
  return tag.toLowerCase();
}

/** The mailbox a bridge names, if its owner may use it. */
function mailboxOf(o: EmailOptions, ownerId: string | null, config: Readonly<Record<string, string>>): Mailbox {
  const id = config.mailboxId?.trim() ?? "";
  const m = id ? o.mail.store.get(o.ownerKey(ownerId), id) : undefined;
  if (!m) throw new BridgeAuthError("That mailbox isn't connected. Pick one from Settings › Mailboxes.");
  return m;
}

/**
 * A mailbox that can't send replies stops the bridge with a clear status (FR-MAIL-6): an old Google or Microsoft
 * sign-in without the send scope, or an IMAP mailbox without an SMTP server.
 */
function refuseWithoutSend(o: EmailOptions, m: Mailbox): void {
  const why = cantSend(o.mail, m);
  if (why) throw new BridgeAuthError(why);
}

/** A mailbox error as the bridge's: a refused sign-in stops it, anything else is retried. */
function bridgeErrorOf(err: unknown): unknown {
  if (err instanceof MailError)
    return err.reason === "signin" ? new BridgeAuthError(err.message) : new BridgeError(err.message);
  return err;
}

export function emailFactory(o: EmailOptions): AdapterFactory {
  const sourceOf = (m: Mailbox) => (o.source ? o.source(m) : sourceFor(o.mail, m));
  return {
    kind: "email",
    secretNames: [],
    fields: EMAIL_FIELDS,
    async check(_secrets, signal, config = {}, ownerId = null) {
      const alias = cleanAlias(config.alias);
      const m = mailboxOf(o, ownerId, config);
      refuseWithoutSend(o, m);
      const source = sourceOf(m);
      try {
        await source.check(signal);
      } catch (err) {
        throw bridgeErrorOf(err);
      } finally {
        await source.close?.().catch(() => undefined);
      }
      return { account: botAddress(m.address, alias) };
    },
    create(bridge: Bridge, _secrets, host?: AdapterHost) {
      return new EmailAdapter(bridge, o, sourceOf, host);
    },
  };
}

/** The chat an email belongs to: the thread's root Message-ID, through a reply to one of ours, or its own. */
export function chatOf(
  m: Pick<MailMessage, "messageId" | "inReplyTo" | "references">,
  sent: Readonly<Record<string, string>> = {},
): string {
  const refs = m.references ?? [];
  for (const id of [m.inReplyTo, ...[...refs].reverse()]) {
    const chat = id ? sent[id] : undefined;
    if (chat) return chat;
  }
  return refs[0] ?? m.inReplyTo ?? m.messageId;
}

export class EmailAdapter implements BridgeAdapter {
  readonly limits = EMAIL_LIMITS;
  private readonly bridge: Bridge;
  private readonly o: EmailOptions;
  private readonly sourceOf: (m: Mailbox) => MailSource;
  private readonly host: AdapterHost | undefined;
  private readonly now: () => number;
  private readonly files = new Map<string, Uint8Array>();
  /** The bridge's state when there's no host (tests). */
  private memory: EmailState | undefined;
  /** The bot's address, once connected. */
  address = "";
  /** Each thread's recent email times (ms), for the loop guard. */
  private readonly rate = new Map<string, number[]>();

  constructor(bridge: Bridge, o: EmailOptions, sourceOf: (m: Mailbox) => MailSource, host?: AdapterHost) {
    this.bridge = bridge;
    this.o = o;
    this.sourceOf = sourceOf;
    this.host = host;
    this.now = o.now ?? Date.now;
  }

  /** The saved state, or a new one that starts now: mail from before the bridge was added isn't answered. */
  state(): EmailState {
    const raw = this.host ? this.host.state.get() : this.memory;
    const s = typeof raw === "object" && raw !== null ? (raw as Partial<EmailState>) : {};
    return {
      since: typeof s.since === "number" ? s.since : this.now(),
      seen: Array.isArray(s.seen) ? s.seen.filter((x): x is string => typeof x === "string") : [],
      threads: typeof s.threads === "object" && s.threads !== null ? s.threads : {},
      ...(typeof s.sent === "object" && s.sent !== null ? { sent: s.sent } : {}),
    };
  }

  private save(s: EmailState): void {
    if (this.host) this.host.state.set(s);
    else this.memory = s;
  }

  async connect(signal: AbortSignal, onEvent: (event: BridgeEvent) => void): Promise<void> {
    const mailbox = mailboxOf(this.o, this.bridge.ownerId, this.bridge.config ?? {});
    refuseWithoutSend(this.o, mailbox);
    this.address = botAddress(mailbox.address, cleanAlias(this.bridge.config?.alias));
    const source = this.sourceOf(mailbox);
    const inner = new AbortController();
    const stop = () => inner.abort(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    let fatal: unknown;
    try {
      try {
        await source.check(signal);
      } catch (err) {
        throw bridgeErrorOf(err);
      }
      // Saved now, so a first run's cursor holds across a restart.
      const start = this.state();
      this.save(start);
      onEvent({ kind: "ready" });
      await watch(source, {
        since: start.since,
        signal: inner.signal,
        ...(this.o.pollMs !== undefined ? { pollMs: this.o.pollMs } : {}),
        ...(this.o.sleep ? { sleep: this.o.sleep } : {}),
        onMessage: (summary) => this.take(source, summary, inner.signal, onEvent),
        onError: (err) => {
          if (err instanceof MailError && err.reason === "signin") {
            fatal = err;
            inner.abort();
            return;
          }
          // MailErrors hold no secret; anything else is named by class only.
          console.warn(
            `Bridge ${this.bridge.id}: couldn't read the mailbox:`,
            err instanceof MailError ? err.message : err instanceof Error ? err.name : "error",
          );
        },
      });
      if (fatal !== undefined) throw bridgeErrorOf(fatal);
    } finally {
      signal.removeEventListener("abort", stop);
      await source.close?.().catch(() => undefined);
    }
  }

  /** One email from the watch loop: handed over when it's new and addressed to the bot. */
  private async take(
    source: MailSource,
    summary: MailSummary,
    signal: AbortSignal,
    onEvent: (event: BridgeEvent) => void,
  ): Promise<void> {
    const s = this.state();
    s.since = Math.max(s.since, summary.date);
    const addressed = summary.to ? summary.to.includes(this.address) : undefined;
    if (s.seen.includes(summary.messageId) || addressed === false) {
      this.save(s);
      return;
    }
    const seen = (...ids: string[]) => {
      s.seen = [...s.seen, ...new Set(ids)].slice(-MAX_SEEN);
      this.save(s);
    };
    // Before reading the message: our own mail, and people not on the allow list, whose mail stays unread (#386).
    if (this.own(summary.from, summary.messageId, s)) return seen(summary.messageId);
    if (addressed && !this.allowed(summary.from)) {
      this.ignore(summary, "not-allowed");
      return seen(summary.messageId);
    }
    let m: MailMessage;
    try {
      m = await source.fetch(summary.id, signal);
    } catch (err) {
      // An email that went away or is too big is skipped; a broken connection is tried again at the next turn.
      if (err instanceof MailError && err.reason === "other") {
        console.warn(`Bridge ${this.bridge.id}: skipped an email: ${err.message}`);
        this.save(s);
        return;
      }
      throw err;
    }
    s.seen = [...s.seen, ...new Set([summary.messageId, m.messageId])].slice(-MAX_SEEN);
    this.save(s);
    if (!(m.to ?? []).includes(this.address) || this.own(m.from, m.messageId, s)) return;
    if (!this.allowed(m.from)) return this.ignore(m, "not-allowed");
    if (failedAuth(m.headers)) return this.ignore(m, "failed-auth");
    if (autoReply(m.headers)) return this.ignore(m, "auto-reply");
    const chatId = chatOf(m, s.sent);
    if (!this.withinRate(chatId, m.date)) return this.ignore(m, "too-many");
    const subject = m.subject.trim();
    const isNew = chatId === m.messageId;
    const body = messageText(m);
    // A new thread's subject is part of what was asked.
    const text = isNew && subject ? `${subject}\n\n${body}`.trim() : body;
    const files: BridgeFile[] = m.attachments.map((a, i) => {
      const id = `${m.id}:${i}`;
      this.files.set(id, a.content);
      return { id, name: a.name, size: a.size, contentType: a.contentType };
    });
    for (const old of this.files.keys()) {
      if (this.files.size <= MAX_HELD_FILES) break;
      this.files.delete(old);
    }
    const { [chatId]: _before, ...others } = s.threads;
    const thread: ThreadRef = {
      sourceId: m.id,
      messageId: m.messageId,
      // The thread so far (with our replies), then what this email names: a reply without References keeps its thread.
      references: [...new Set([...(_before?.references ?? []), ...(m.references ?? []), m.messageId])].slice(-50),
      subject,
      from: m.from,
      ...(m.threadId ? { threadId: m.threadId } : {}),
    };
    // Re-inserted last, so the oldest thread goes first when there are too many.
    const threads: Record<string, ThreadRef> = { ...others, [chatId]: thread };
    const keys = Object.keys(threads);
    for (const k of keys.slice(0, Math.max(0, keys.length - MAX_THREADS))) delete threads[k];
    s.threads = threads;
    this.save(s);
    onEvent({
      kind: "message",
      id: m.messageId,
      chatId,
      userId: m.from,
      ...(m.fromName ? { userName: m.fromName } : {}),
      ...(subject ? { chatName: subject } : {}),
      text,
      ...(files.length ? { files } : {}),
      at: m.date,
    });
  }

  /** Mail from the bot's own address, or one the bridge sent: never answered (#386). The owner may write from the
   * mailbox's own address to its alias. */
  private own(from: string, messageId: string, s: EmailState): boolean {
    return from === this.address || s.sent?.[messageId] !== undefined;
  }

  /** On the allow list as saved now: it can change while the bridge runs. */
  private allowed(from: string): boolean {
    return onAllowList(this.host?.bridge?.() ?? this.bridge, from);
  }

  private ignore(m: Pick<MailSummary, "from" | "subject" | "date">, reason: IgnoredMail["reason"]): void {
    this.host?.ignored?.({ from: m.from, subject: m.subject.slice(0, 200), at: m.date, reason });
  }

  /** At most MAX_PER_THREAD_HOUR emails per thread in any hour (#386), so two bots can't answer each other forever. */
  private withinRate(chatId: string, at: number): boolean {
    const now = Math.max(at, this.now());
    const recent = (this.rate.get(chatId) ?? []).filter((t) => now - t < HOUR_MS);
    if (recent.length >= MAX_PER_THREAD_HOUR) {
      this.rate.set(chatId, recent);
      return false;
    }
    this.rate.set(chatId, [...recent, now]);
    if (this.rate.size > MAX_THREADS) {
      for (const k of this.rate.keys()) {
        this.rate.delete(k);
        break;
      }
    }
    return true;
  }

  /**
   * Replies to the thread's last email (#385): to its sender, from the bot's address, `Re:` its subject, with
   * In-Reply-To and References set, the text as written plus a simple HTML part, and the files attached.
   */
  async send(chatId: string, message: OutMessage, signal: AbortSignal): Promise<MessageRef> {
    const s = this.state();
    const thread = s.threads[chatId];
    if (!thread) throw new BridgeError("There's no email in this thread to reply to.");
    const mailbox = mailboxOf(this.o, this.bridge.ownerId, this.bridge.config ?? {});
    const from = this.address || botAddress(mailbox.address, cleanAlias(this.bridge.config?.alias));
    const files: ReplyFile[] = [];
    const left: string[] = [];
    for (const f of message.files ?? []) {
      try {
        const size = (await stat(f.path)).size;
        if (size > this.limits.fileBytes) {
          left.push(f.name);
          continue;
        }
        files.push({ name: f.name, content: new Uint8Array(await readFile(f.path)) });
      } catch (err) {
        console.warn(`Bridge ${this.bridge.id}: couldn't attach a file:`, err instanceof Error ? err.name : "error");
        left.push(f.name);
      }
    }
    const text = left.length ? `${message.text}\n\n(Too big to attach: ${left.join(", ")}.)` : message.text;
    let sent: Sent;
    try {
      sent = await (this.o.send ?? ((m, r, sig) => sendReply(this.o.mail, m, r, sig)))(
        mailbox,
        {
          from,
          to: thread.from,
          subject: thread.subject,
          inReplyTo: thread.messageId,
          references: thread.references,
          sourceId: thread.sourceId,
          ...(thread.threadId ? { threadId: thread.threadId } : {}),
          text,
          html: simpleHtml(text),
          files,
        },
        signal,
      );
    } catch (err) {
      throw bridgeErrorOf(err);
    }
    const after = this.state();
    if (sent.messageId) {
      const sentIds = { ...(after.sent ?? {}), [sent.messageId]: chatId };
      const keys = Object.keys(sentIds);
      for (const k of keys.slice(0, Math.max(0, keys.length - MAX_SEEN))) delete sentIds[k];
      after.sent = sentIds;
      const t = after.threads[chatId];
      if (t) after.threads[chatId] = { ...t, references: [...t.references, sent.messageId].slice(-50) };
      this.save(after);
    }
    return { chatId, id: sent.messageId || `sent:${randomUUID()}` };
  }

  /** Sent mail can't change: the core posts email replies once, when done (`canEdit` is false). */
  async edit(_ref: MessageRef, _message: OutMessage, _signal: AbortSignal): Promise<void> {}

  async download(file: BridgeFile): Promise<Uint8Array> {
    const content = this.files.get(file.id);
    if (!content) throw new BridgeError(`${file.name} isn't held any more. Send it again.`);
    this.files.delete(file.id);
    return content;
  }
}
