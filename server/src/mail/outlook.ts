// An Outlook mailbox (#280) through Microsoft Graph, with the token of the Microsoft connector (#290).
import type { MailMessage, MailSummary } from "../types.ts";
import { asObject, asString, type RestOptions, restGet } from "./rest.ts";
import { firstAddress, LIST_LIMIT, MailError, type MailSource, parseMessage, toSecond } from "./source.ts";

export const GRAPH_API = "https://graph.microsoft.com";
const ID = /^[A-Za-z0-9_=+/-]{1,400}$/;

export class OutlookSource implements MailSource {
  private readonly opts: RestOptions;
  private readonly base: string;

  constructor(opts: RestOptions) {
    this.opts = opts;
    this.base = `${opts.base ?? GRAPH_API}/v1.0/me`;
  }

  async check(signal: AbortSignal): Promise<{ address: string }> {
    const me = asObject(await restGet(this.opts, `${this.base}?$select=mail,userPrincipalName`, signal));
    const address = asString(me.mail) || asString(me.userPrincipalName);
    if (!address) throw new MailError("other");
    return { address };
  }

  async list(sinceMs: number, signal: AbortSignal): Promise<MailSummary[]> {
    // receivedDateTime has whole seconds: mail from the same second as `since` counts.
    const since = toSecond(sinceMs);
    const query = [
      `$filter=${encodeURIComponent(`receivedDateTime ge ${new Date(since).toISOString()}`)}`,
      "$orderby=receivedDateTime%20asc",
      `$top=${LIST_LIMIT}`,
      "$select=id,internetMessageId,from,subject,receivedDateTime,toRecipients,ccRecipients",
    ].join("&");
    const page = asObject(await restGet(this.opts, `${this.base}/mailFolders/inbox/messages?${query}`, signal));
    const out: MailSummary[] = [];
    for (const item of Array.isArray(page.value) ? page.value : []) {
      const m = asObject(item);
      const id = asString(m.id);
      const arrived = Date.parse(asString(m.receivedDateTime));
      if (!ID.test(id) || !Number.isFinite(arrived) || arrived < since) continue;
      const sender = asObject(asObject(m.from).emailAddress);
      const { from, fromName } = firstAddress({
        value: [{ address: asString(sender.address), name: asString(sender.name) }],
        html: "",
        text: "",
      });
      const to = [m.toRecipients, m.ccRecipients]
        .flatMap((l) => (Array.isArray(l) ? l : []))
        .map((r) => asString(asObject(asObject(r).emailAddress).address).toLowerCase())
        .filter((a) => a !== "");
      out.push({
        id,
        messageId: asString(m.internetMessageId) || id,
        from,
        ...(fromName ? { fromName } : {}),
        subject: asString(m.subject),
        date: arrived,
        // Graph lists no Delivered-To: without a match here the bridge reads the whole message (#384).
        ...(to.length ? { to } : {}),
      });
    }
    return out.sort((a, b) => a.date - b.date);
  }

  async fetch(id: string, signal: AbortSignal): Promise<MailMessage> {
    if (!ID.test(id)) throw new MailError("other", "That email isn't in the mailbox any more.");
    const path = `${this.base}/messages/${encodeURIComponent(id)}`;
    const meta = asObject(await restGet(this.opts, `${path}?$select=receivedDateTime`, signal));
    const raw = await restGet(this.opts, `${path}/$value`, signal, true);
    return parseMessage(id, raw, Date.parse(asString(meta.receivedDateTime)) || Date.now());
  }
}
