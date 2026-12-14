// A Gmail mailbox (#280) through the Gmail REST API, with the token of the Google connector (#289).
import type { MailMessage, MailSummary } from "../types.ts";
import { asObject, asString, type RestOptions, restGet } from "./rest.ts";
import { LIST_LIMIT, MailError, type MailSource, parseHeaders, parseMessage } from "./source.ts";

export const GMAIL_API = "https://gmail.googleapis.com";
const ID = /^[A-Za-z0-9_-]{1,200}$/;

export class GmailSource implements MailSource {
  private readonly opts: RestOptions;
  private readonly base: string;

  constructor(opts: RestOptions) {
    this.opts = opts;
    this.base = `${opts.base ?? GMAIL_API}/gmail/v1/users/me`;
  }

  async check(signal: AbortSignal): Promise<{ address: string }> {
    const profile = asObject(await restGet(this.opts, `${this.base}/profile`, signal));
    const address = asString(profile.emailAddress);
    if (!address) throw new MailError("other");
    return { address };
  }

  async list(since: number, signal: AbortSignal): Promise<MailSummary[]> {
    // after: takes seconds; a second early, and the exact cut comes after.
    const q = `in:inbox after:${Math.floor(since / 1000) - 1}`;
    const page = asObject(
      await restGet(this.opts, `${this.base}/messages?q=${encodeURIComponent(q)}&maxResults=${LIST_LIMIT}`, signal),
    );
    const ids = (Array.isArray(page.messages) ? page.messages : [])
      .map((m) => asString(asObject(m).id))
      .filter((id) => ID.test(id));
    const out: MailSummary[] = [];
    for (const id of ids) {
      const meta = asObject(
        await restGet(
          this.opts,
          `${this.base}/messages/${id}?format=metadata&metadataHeaders=Message-ID&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date&metadataHeaders=To&metadataHeaders=Cc&metadataHeaders=Delivered-To`,
          signal,
        ),
      );
      const arrived = Number(asString(meta.internalDate));
      if (!Number.isFinite(arrived) || arrived < since) continue;
      const headers = (
        Array.isArray(asObject(meta.payload).headers) ? (asObject(meta.payload).headers as unknown[]) : []
      )
        .map(asObject)
        .map((h) => `${asString(h.name)}: ${asString(h.value).replace(/[\r\n]+/g, " ")}`)
        .join("\r\n");
      out.push(await parseHeaders(id, Buffer.from(`${headers}\r\n\r\n`), arrived));
    }
    return out.sort((a, b) => a.date - b.date);
  }

  async fetch(id: string, signal: AbortSignal): Promise<MailMessage> {
    if (!ID.test(id)) throw new MailError("other", "That email isn't in the mailbox any more.");
    const msg = asObject(await restGet(this.opts, `${this.base}/messages/${id}?format=raw`, signal));
    const raw = asString(msg.raw);
    if (!raw) throw new MailError("other");
    const parsed = await parseMessage(
      id,
      Buffer.from(raw, "base64url"),
      Number(asString(msg.internalDate)) || Date.now(),
    );
    const threadId = asString(msg.threadId);
    return ID.test(threadId) ? { ...parsed, threadId } : parsed;
  }
}
