// The one way the gateway reads a mailbox (#280), whatever its kind, and the loop that watches one.
import { type AddressObject, type ParsedMail, simpleParser } from "mailparser";
import type { MailMessage, MailSummary } from "../types.ts";

/** Mail newer than this is looked for every two minutes when the server can't push it (IMAP IDLE). */
export const POLL_MS = 2 * 60_000;
/** How long an IDLE waits before it is renewed (servers drop it after 30 minutes). */
export const IDLE_MS = 25 * 60_000;
/** The most a `list` gives back; the rest come at the next one. */
export const LIST_LIMIT = 50;
/** The largest email read whole (attachments included): the usual limit mail providers set. */
export const MAX_MESSAGE_BYTES = 25 * 1024 * 1024;
export const TOO_BIG = "That email is too big to read (25 MB at most).";

/** A time cut to its whole second: IMAP and Graph give arrival times in seconds. */
export const toSecond = (ms: number): number => Math.floor(ms / 1000) * 1000;

export type MailErrorReason = "signin" | "unreachable" | "other";

/**
 * A mailbox that can't be read, with a message for the person. It never holds a password, a token or the server's
 * own words: a message is picked from the reason.
 */
export class MailError extends Error {
  readonly reason: MailErrorReason;
  constructor(reason: MailErrorReason, message?: string) {
    super(message ?? MESSAGES[reason]);
    this.reason = reason;
  }
}

const MESSAGES: Record<MailErrorReason, string> = {
  signin: "The mailbox didn't accept the sign-in. Check the address and the app password.",
  unreachable: "Couldn't reach the mail server. Check the server name and your connection.",
  other: "The mailbox couldn't be read just now. Try again in a minute.",
};

/** An abort as an error that says so, for code that waits on the signal. */
export function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new DOMException("The operation was aborted.", "AbortError");
}

export interface MailSource {
  /** Signs in and opens the inbox; gives the mailbox's address as the server knows it. */
  check(signal: AbortSignal): Promise<{ address: string }>;
  /** Inbox mail that arrived at or after `since` (ms), oldest first, at most LIST_LIMIT. */
  list(since: number, signal: AbortSignal): Promise<MailSummary[]>;
  /** One message, parsed. */
  fetch(id: string, signal: AbortSignal): Promise<MailMessage>;
  /** Waits for the server to say new mail came (IMAP IDLE), up to `ms`. Missing or "unsupported": the watcher polls. */
  wait?(signal: AbortSignal, ms: number): Promise<"new" | "timeout" | "unsupported">;
  /** Lets go of a connection the source keeps open. */
  close?(): Promise<void>;
}

export interface WatchOptions {
  /** Mail from this time on (ms) is handed over. */
  since: number;
  signal: AbortSignal;
  /** Called for each email, oldest first; the watcher waits for it. */
  onMessage(summary: MailSummary): Promise<void> | void;
  /** Called when a look at the mailbox failed; the watcher tries again at the next turn. */
  onError?(err: unknown): void;
  pollMs?: number;
  /** For tests: how a poll waits. */
  sleep?(ms: number, signal: AbortSignal): Promise<void>;
}

/**
 * Watches a mailbox until the signal fires: looks for mail since the cursor, hands it over, then waits for the
 * server's word (IDLE) or the next poll. The cursor moves to the newest date seen, so the newest email can come
 * twice; callers dedupe by Message-ID.
 */
export async function watch(source: MailSource, opts: WatchOptions): Promise<void> {
  const { signal } = opts;
  const sleep = opts.sleep ?? sleepFor;
  const pollMs = opts.pollMs ?? POLL_MS;
  let since = opts.since;
  try {
    while (!signal.aborted) {
      let failed = false;
      try {
        const before = since;
        const found = await source.list(since, signal);
        for (const m of found) {
          if (signal.aborted) return;
          await opts.onMessage(m);
          since = Math.max(since, m.date);
        }
        // A full page: there's more, so look again at once (if the cursor moved, or it would loop).
        if (found.length >= LIST_LIMIT && since > before) continue;
      } catch (err) {
        if (signal.aborted) return;
        failed = true;
        opts.onError?.(err);
      }
      if (source.wait && !failed) {
        try {
          if ((await source.wait(signal, IDLE_MS)) !== "unsupported") continue;
        } catch (err) {
          if (signal.aborted) return;
          opts.onError?.(err);
        }
      }
      await sleep(pollMs, signal).catch(() => undefined);
    }
  } finally {
    await source.close?.().catch((err: unknown) => opts.onError?.(err));
  }
}

function sleepFor(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(abortError(signal));
    const timer = setTimeout(done, ms);
    function done() {
      signal.removeEventListener("abort", stop);
      resolve();
    }
    function stop() {
      clearTimeout(timer);
      reject(abortError(signal));
    }
    signal.addEventListener("abort", stop, { once: true });
  });
}

/** The first address of a From header: lower-case address and display name. */
export function firstAddress(from: AddressObject | AddressObject[] | undefined): { from: string; fromName?: string } {
  const list = Array.isArray(from) ? from : from ? [from] : [];
  for (const group of list) {
    for (const a of group.value) {
      if (a.address) return { from: a.address.toLowerCase(), ...(a.name ? { fromName: a.name } : {}) };
    }
  }
  return { from: "" };
}

/** A whole message's source, parsed. `id` and `arrived` (when the server got it, not the Date header anyone can write) come from the source. */
export async function parseMessage(id: string, raw: Buffer, arrived: number): Promise<MailMessage> {
  if (raw.length > MAX_MESSAGE_BYTES) throw new MailError("other", TOO_BIG);
  const parsed = await simpleParser(raw, { skipImageLinks: true });
  const html = typeof parsed.html === "string" ? parsed.html : undefined;
  const text = parsed.text ?? (html ? html.replace(/<[^>]*>/g, " ") : "");
  const to = recipients(parsed);
  const references = (Array.isArray(parsed.references) ? parsed.references : [parsed.references ?? ""])
    .flatMap((r) => r.split(/\s+/))
    .filter((r) => r !== "");
  const headers: Record<string, string> = {};
  for (const name of CHECKED_HEADERS) {
    const v = headerText(parsed.headers.get(name));
    if (v) headers[name] = v;
  }
  return {
    id,
    messageId: parsed.messageId ?? id,
    ...firstAddress(parsed.from),
    subject: parsed.subject ?? "",
    date: arrived,
    ...(to.length ? { to } : {}),
    ...(html ? { html } : {}),
    ...(parsed.inReplyTo ? { inReplyTo: parsed.inReplyTo.trim() } : {}),
    ...(references.length ? { references } : {}),
    ...(Object.keys(headers).length ? { headers } : {}),
    text,
    attachments: parsed.attachments.map((a) => ({
      name: a.filename ?? "attachment",
      size: a.size,
      contentType: a.contentType,
      content: new Uint8Array(a.content),
    })),
  };
}

/** A summary from the headers lists read. */
export async function parseHeaders(id: string, headers: Buffer, arrived: number): Promise<MailSummary> {
  const m = await parseMessage(id, headers, arrived);
  return {
    id: m.id,
    messageId: m.messageId,
    from: m.from,
    ...(m.fromName ? { fromName: m.fromName } : {}),
    subject: m.subject,
    date: m.date,
    ...(m.to ? { to: m.to } : {}),
  };
}

/** The headers kept on a message for the email bridge's checks (#386). */
const CHECKED_HEADERS = ["authentication-results", "auto-submitted", "precedence", "list-id"] as const;

type HeaderValue = ReturnType<ParsedMail["headers"]["get"]>;

/** A header's value as text; repeated ones joined with a newline. */
function headerText(v: HeaderValue): string {
  if (typeof v === "string") return v.trim();
  if (Array.isArray(v))
    return v
      .map((x) => (typeof x === "string" ? x.trim() : ""))
      .filter(Boolean)
      .join("\n");
  if (typeof v === "object" && v !== null && "text" in v && typeof v.text === "string") return v.text.trim();
  if (typeof v === "object" && v !== null && "value" in v && typeof v.value === "string") return v.value.trim();
  return "";
}

/** The To, Cc and Delivered-To addresses, lower case, without repeats (#384). */
export function recipients(parsed: Pick<ParsedMail, "to" | "cc" | "headers">): string[] {
  const out = new Set<string>();
  const add = (v: unknown) => {
    for (const group of Array.isArray(v) ? v : [v]) {
      if (typeof group === "string") {
        for (const m of group.matchAll(/[^\s<>,;"]+@[^\s<>,;"]+/g)) out.add(m[0].toLowerCase());
        continue;
      }
      if (typeof group !== "object" || group === null || !("value" in group) || !Array.isArray(group.value)) continue;
      for (const a of group.value as { address?: unknown; group?: unknown }[]) {
        if (typeof a.address === "string" && a.address) out.add(a.address.toLowerCase());
        if (Array.isArray(a.group)) add({ value: a.group });
      }
    }
  };
  add(parsed.to);
  add(parsed.cc);
  add(parsed.headers.get("delivered-to"));
  return [...out];
}
