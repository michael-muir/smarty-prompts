// A fake mailbox for the email bridge's tests (#384): raw emails in memory behind the MailSource interface, parsed by
// the same parser the real sources use. Offline.
import { MailError, type MailSource, parseHeaders, parseMessage } from "../../src/mail/source.ts";
import type { MailMessage, MailSummary } from "../../src/types.ts";

export interface RawMail {
  id: string;
  raw: string;
  arrived: number;
}

export interface MailParts {
  from: string;
  to: string;
  subject?: string;
  messageId: string;
  inReplyTo?: string;
  references?: string;
  text?: string;
  html?: string;
  headers?: Record<string, string>;
  attachment?: { name: string; content: string };
}

/** An RFC 822 email from its parts. */
export function rawMail(p: MailParts): string {
  const head = [
    `From: ${p.from}`,
    `To: ${p.to}`,
    `Subject: ${p.subject ?? "Hello"}`,
    `Message-ID: ${p.messageId}`,
    "Date: Sat, 12 Dec 2026 10:00:00 +0000",
    "MIME-Version: 1.0",
    ...(p.inReplyTo ? [`In-Reply-To: ${p.inReplyTo}`] : []),
    ...(p.references ? [`References: ${p.references}`] : []),
    ...Object.entries(p.headers ?? {}).map(([k, v]) => `${k}: ${v}`),
  ];
  const body = p.html
    ? { type: "text/html; charset=utf-8", text: p.html }
    : { type: "text/plain; charset=utf-8", text: p.text ?? "" };
  if (!p.attachment) return [...head, `Content-Type: ${body.type}`, "", body.text, ""].join("\r\n");
  return [
    ...head,
    'Content-Type: multipart/mixed; boundary="b1"',
    "",
    "--b1",
    `Content-Type: ${body.type}`,
    "",
    body.text,
    "--b1",
    `Content-Type: text/plain; name="${p.attachment.name}"`,
    `Content-Disposition: attachment; filename="${p.attachment.name}"`,
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from(p.attachment.content).toString("base64"),
    "--b1--",
    "",
  ].join("\r\n");
}

export class FakeMailbox implements MailSource {
  readonly mail: RawMail[] = [];
  readonly fetched: string[] = [];
  address = "me@example.com";
  /** Set to make check fail. */
  refuse: MailError | undefined;
  /** Hands out each list call's `since`. */
  readonly lists: number[] = [];
  private next = 1;

  add(p: MailParts, arrived: number): string {
    const id = String(this.next++);
    this.mail.push({ id, raw: rawMail(p), arrived });
    return id;
  }

  async check(): Promise<{ address: string }> {
    if (this.refuse) throw this.refuse;
    return { address: this.address };
  }

  async list(since: number): Promise<MailSummary[]> {
    this.lists.push(since);
    const out: MailSummary[] = [];
    for (const m of this.mail) {
      if (m.arrived < since) continue;
      const head = m.raw.split("\r\n\r\n")[0] ?? "";
      out.push(await parseHeaders(m.id, Buffer.from(`${head}\r\n\r\n`), m.arrived));
    }
    return out.sort((a, b) => a.date - b.date);
  }

  async fetch(id: string): Promise<MailMessage> {
    this.fetched.push(id);
    const m = this.mail.find((x) => x.id === id);
    if (!m) throw new MailError("other", "That email isn't in the mailbox any more.");
    return parseMessage(id, Buffer.from(m.raw), m.arrived);
  }
}
