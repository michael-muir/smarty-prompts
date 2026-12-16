// Sending an email bridge's replies (#385) and team invites (#398), one way per mailbox kind: SMTP through nodemailer
// for IMAP mailboxes, Gmail's users.messages.send, and Graph's reply or sendMail. No error holds a password or token.
import { randomUUID } from "node:crypto";
import type { ConnectionOptions } from "node:tls";
import { createTransport } from "nodemailer";
import type { Mailbox } from "../types.ts";
import { GMAIL_API } from "./gmail.ts";
import type { MailDeps } from "./mailboxes.ts";
import { GRAPH_API } from "./outlook.ts";
import { abortError, MailError } from "./source.ts";

/** SMTP with TLS from the start; any other port must offer STARTTLS. */
export const SMTPS_PORT = 465;
const TIMEOUT_MS = 30_000;

export interface ReplyFile {
  name: string;
  content: Uint8Array;
  contentType?: string;
}

/** A reply in an email thread. */
export interface MailReply {
  /** The bot's address: the mailbox's, or its plus alias. */
  from: string;
  to: string;
  subject: string;
  /** The Message-ID answered, and the thread's Message-IDs (oldest first). */
  inReplyTo: string;
  references: readonly string[];
  /** The source's id of the message answered (Graph replies to it). */
  sourceId: string;
  /** Gmail's thread id, so the reply stays in the conversation. */
  threadId?: string;
  text: string;
  html: string;
  files?: readonly ReplyFile[];
}

/** What sending gives back: the reply's Message-ID, when known. */
export interface Sent {
  messageId: string;
}

/** The SMTP options nodemailer gets; tests read them. */
export interface SmtpOptions {
  host: string;
  port: number;
  secure: boolean;
  requireTLS: true;
  auth: { user: string; pass: string };
  tls?: Pick<ConnectionOptions, "ca">;
  connectionTimeout: number;
  greetingTimeout: number;
  socketTimeout: number;
}

/** Hands a message to an SMTP server; replaced in tests. */
export type SmtpSend = (
  opts: SmtpOptions,
  message: Buffer,
  envelope: { from: string; to: string[] },
  signal: AbortSignal,
) => Promise<void>;

export interface SendDeps {
  smtp?: SmtpSend;
  /** For tests: the emulators' certificate authority. */
  smtpTls?: Pick<ConnectionOptions, "ca">;
}

/** "Re: " once, whatever the thread's subject already has. */
export function replySubject(subject: string): string {
  const s = subject.trim();
  return /^re:/i.test(s) ? s : `Re: ${s || "(no subject)"}`;
}

/** Markdown as a simple HTML part: paragraphs, line breaks, bold, italics, code and links; everything else escaped. */
export function simpleHtml(md: string): string {
  const esc = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const blocks = md.replace(/\r\n?/g, "\n").split(/\n{2,}/);
  const html = blocks.map((block) => {
    const fence = /^```[^\n]*\n([\s\S]*?)\n?```$/.exec(block.trim());
    if (fence) return `<pre>${esc(fence[1] ?? "")}</pre>`;
    const inline = esc(block)
      .replace(/`([^`\n]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>")
      .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<i>$2</i>")
      .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>')
      .replace(/\n/g, "<br>\n");
    return `<p>${inline}</p>`;
  });
  return `<!doctype html><html><body>${html.join("\n")}</body></html>`;
}

/** A Message-ID in the sender's domain, so replies to it can be told apart. */
export function newMessageId(from: string): string {
  const domain = from.slice(from.lastIndexOf("@") + 1).replace(/[^a-z0-9.-]/gi, "") || "smartyprompts.invalid";
  return `<${randomUUID()}@${domain}>`;
}

/** The reply as an RFC 822 message, built by nodemailer without sending it. */
export async function buildMessage(reply: MailReply, messageId: string): Promise<Buffer> {
  const composer = createTransport({ streamTransport: true, buffer: true, newline: "windows" });
  const info = await composer.sendMail({
    from: reply.from,
    to: reply.to,
    subject: replySubject(reply.subject),
    messageId,
    inReplyTo: reply.inReplyTo,
    references: [...reply.references],
    text: reply.text,
    html: reply.html,
    attachments: (reply.files ?? []).map((f) => ({
      filename: f.name,
      content: Buffer.from(f.content),
      ...(f.contentType ? { contentType: f.contentType } : {}),
    })),
  });
  const out = info.message;
  return Buffer.isBuffer(out) ? out : Buffer.from(String(out));
}

/** Sends a reply from the mailbox. Throws MailError: "signin" when the credentials or scope are refused. */
export async function sendReply(
  d: MailDeps & SendDeps,
  m: Mailbox,
  reply: MailReply,
  signal: AbortSignal,
): Promise<Sent> {
  if (signal.aborted) throw abortError(signal);
  const messageId = newMessageId(reply.from);
  if (m.kind === "imap") {
    const opts = smtpOptions(d, m);
    const raw = await buildMessage(reply, messageId);
    await (d.smtp ?? smtpSend)(opts, raw, { from: m.address, to: [reply.to] }, signal);
    return { messageId };
  }
  const connectorId = m.secretRef.startsWith("connector:") ? m.secretRef.slice("connector:".length) : "";
  if (m.kind === "gmail") {
    const raw = await buildMessage(reply, messageId);
    const base = `${d.gmailBase ?? GMAIL_API}/gmail/v1/users/me/messages/send`;
    await post(
      d,
      connectorId,
      base,
      { raw: raw.toString("base64url"), ...(reply.threadId ? { threadId: reply.threadId } : {}) },
      signal,
      m.id,
    );
    return { messageId };
  }
  // Graph sets the headers of a reply itself (In-Reply-To, References, Re:); its Message-ID isn't returned.
  const base = `${d.graphBase ?? GRAPH_API}/v1.0/me/messages/${encodeURIComponent(reply.sourceId)}/reply`;
  await post(
    d,
    connectorId,
    base,
    {
      message: {
        body: { contentType: "HTML", content: reply.html },
        ...(reply.files?.length
          ? {
              attachments: reply.files.map((f) => ({
                "@odata.type": "#microsoft.graph.fileAttachment",
                name: f.name,
                contentBytes: Buffer.from(f.content).toString("base64"),
                ...(f.contentType ? { contentType: f.contentType } : {}),
              })),
            }
          : {}),
      },
    },
    signal,
    m.id,
  );
  return { messageId: "" };
}

/** POSTs JSON with the connector's token; a refusal is a MailError without the server's words. */
async function post(
  d: MailDeps,
  connectorId: string,
  url: string,
  body: unknown,
  signal: AbortSignal,
  label: string,
): Promise<void> {
  const token = await d.tokens(connectorId, signal);
  if (signal.aborted) throw abortError(signal);
  let res: Response;
  try {
    res = await (d.fetch ?? fetch)(url, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
    });
  } catch (err) {
    if (signal.aborted) throw abortError(signal);
    console.warn(
      `Mailbox ${label}: couldn't reach the mail API to send (${err instanceof Error ? err.name : "error"}).`,
    );
    throw new MailError("unreachable");
  }
  await res.body?.cancel().catch(() => undefined);
  if (res.ok) return;
  console.warn(`Mailbox ${label}: the mail API refused a send (${res.status}).`);
  if (res.status === 401 || res.status === 403) {
    throw new MailError("signin", "The account didn't allow sending. Reconnect it to allow sending.");
  }
  throw new MailError(res.status >= 500 || res.status === 429 ? "unreachable" : "other", "The reply couldn't be sent.");
}

/** An IMAP mailbox's SMTP options; throws MailError("signin") when its server or password is missing. */
function smtpOptions(d: MailDeps & SendDeps, m: Mailbox): SmtpOptions {
  const password = d.store.password(m);
  if (password === undefined || !m.smtpHost) {
    throw new MailError("signin", "The mailbox can't send: add its SMTP server and app password again.");
  }
  const port = m.smtpPort ?? SMTPS_PORT;
  return {
    host: m.smtpHost,
    port,
    secure: port === SMTPS_PORT,
    // STARTTLS is required on any other port: a server without it is refused, never used in the clear.
    requireTLS: true,
    auth: { user: m.username ?? m.address, pass: password },
    ...(d.smtpTls ? { tls: d.smtpTls } : {}),
    connectionTimeout: TIMEOUT_MS,
    greetingTimeout: TIMEOUT_MS,
    socketTimeout: TIMEOUT_MS,
  };
}

/** A new message (not a reply), such as a team invite (#398). */
export interface MailMessageOut {
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** Sends a new message from the mailbox. Throws MailError like sendReply. */
export async function sendMessage(
  d: MailDeps & SendDeps,
  m: Mailbox,
  message: MailMessageOut,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) throw abortError(signal);
  if (m.kind === "outlook") {
    const connectorId = m.secretRef.startsWith("connector:") ? m.secretRef.slice("connector:".length) : "";
    const body = {
      message: {
        subject: message.subject,
        body: { contentType: "HTML", content: message.html },
        toRecipients: [{ emailAddress: { address: message.to } }],
      },
    };
    await post(d, connectorId, `${d.graphBase ?? GRAPH_API}/v1.0/me/sendMail`, body, signal, m.id);
    return;
  }
  const composer = createTransport({ streamTransport: true, buffer: true, newline: "windows" });
  const info = await composer.sendMail({ ...message, messageId: newMessageId(message.from) });
  const raw = Buffer.isBuffer(info.message) ? info.message : Buffer.from(String(info.message));
  if (m.kind === "gmail") {
    const connectorId = m.secretRef.startsWith("connector:") ? m.secretRef.slice("connector:".length) : "";
    const url = `${d.gmailBase ?? GMAIL_API}/gmail/v1/users/me/messages/send`;
    await post(d, connectorId, url, { raw: raw.toString("base64url") }, signal, m.id);
    return;
  }
  const opts = smtpOptions(d, m);
  await (d.smtp ?? smtpSend)(opts, raw, { from: m.address, to: [message.to] }, signal);
}

/** Sends through SMTP with nodemailer; an abort closes the connection. */
async function smtpSend(
  opts: SmtpOptions,
  message: Buffer,
  envelope: { from: string; to: string[] },
  signal: AbortSignal,
): Promise<void> {
  const transport = createTransport({ ...opts, logger: false, debug: false });
  const stop = () => transport.close();
  signal.addEventListener("abort", stop, { once: true });
  try {
    await transport.sendMail({ envelope, raw: message });
  } catch (err) {
    if (signal.aborted) throw abortError(signal);
    const e = (typeof err === "object" && err !== null ? err : {}) as { code?: unknown; responseCode?: unknown };
    console.warn(`SMTP send failed (${typeof e.code === "string" ? e.code : "error"}).`);
    if (e.code === "EAUTH" || e.responseCode === 535) throw new MailError("signin");
    throw new MailError(
      typeof e.code === "string" && /^E(CONNECTION|DNS|SOCKET|TLS|TIMEDOUT)/.test(e.code) ? "unreachable" : "other",
      "The reply couldn't be sent.",
    );
  } finally {
    signal.removeEventListener("abort", stop);
    transport.close();
  }
}
