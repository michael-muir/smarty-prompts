// The /mailboxes routes (#280): what Settings › Mailboxes lists, adds, checks and removes. No answer holds a
// password, a token or where one is kept.
import type { NewMailbox } from "../types.ts";
import { addMailbox, checkMailbox, type MailDeps, mailboxView, setSmtp } from "./mailboxes.ts";
import { MailError } from "./source.ts";
import { MailboxError } from "./store.ts";

export interface RouteAnswer {
  status: number;
  body: unknown;
}

/** Answers a /mailboxes request for `ownerId`. `rest` follows /mailboxes; `signal` fires when the request closes. */
export async function mailRoute(
  d: MailDeps,
  ownerId: string,
  method: string,
  rest: readonly string[],
  body: unknown,
  signal: AbortSignal,
): Promise<RouteAnswer> {
  try {
    if (rest.length === 0 && method === "GET") {
      return { status: 200, body: d.store.list(ownerId).map((m) => mailboxView(d, m)) };
    }
    if (rest.length === 0 && method === "POST") {
      const input = readNewMailbox(body);
      if (typeof input === "string") return { status: 400, body: { error: input } };
      return { status: 201, body: mailboxView(d, await addMailbox(d, ownerId, input, signal)) };
    }
    const id = rest[0] ?? "";
    const mailbox = id ? d.store.get(ownerId, id) : undefined;
    if (rest.length === 2 && rest[1] === "check" && method === "POST") {
      if (!mailbox) return notFound();
      return { status: 200, body: mailboxView(d, await checkMailbox(d, mailbox, signal)) };
    }
    // An IMAP mailbox's SMTP server for email bridge replies (#385): {smtpHost, smtpPort?}; an empty host clears it.
    if (rest.length === 1 && method === "PATCH") {
      if (!mailbox) return notFound();
      const b = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
      return { status: 200, body: mailboxView(d, setSmtp(d, mailbox, b.smtpHost, b.smtpPort)) };
    }
    if (rest.length === 1 && method === "DELETE") {
      if (!mailbox) return notFound();
      d.store.remove(ownerId, mailbox.id);
      return { status: 204, body: undefined };
    }
    return { status: 404, body: { error: "Not found" } };
  } catch (err) {
    if (err instanceof MailboxError) return { status: 400, body: { error: err.message } };
    if (err instanceof MailError) return { status: 502, body: { error: err.message, reason: err.reason } };
    if (signal.aborted) return { status: 499, body: { error: "The request was closed." } };
    throw err;
  }
}

const notFound = (): RouteAnswer => ({ status: 404, body: { error: "That mailbox isn't connected." } });

/** A new mailbox's shape from a request body, or what's wrong with it; the values are checked when it's added. */
export function readNewMailbox(body: unknown): NewMailbox | string {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return "Send the mailbox as a JSON object.";
  const b = body as Record<string, unknown>;
  if (b.kind === "imap") {
    for (const key of ["address", "host", "password"]) {
      if (typeof b[key] !== "string") return `${key} must be a string.`;
    }
    if (b.username !== undefined && typeof b.username !== "string") return "username must be a string.";
    if (b.port !== undefined && typeof b.port !== "number") return "port must be a number.";
    if (b.smtpHost !== undefined && typeof b.smtpHost !== "string") return "smtpHost must be a string.";
    if (b.smtpPort !== undefined && typeof b.smtpPort !== "number") return "smtpPort must be a number.";
    return {
      kind: "imap",
      address: b.address as string,
      host: b.host as string,
      password: b.password as string,
      ...(typeof b.username === "string" ? { username: b.username } : {}),
      ...(typeof b.port === "number" ? { port: b.port } : {}),
      ...(typeof b.smtpHost === "string" ? { smtpHost: b.smtpHost } : {}),
      ...(typeof b.smtpPort === "number" ? { smtpPort: b.smtpPort } : {}),
    };
  }
  if (b.kind === "gmail" || b.kind === "outlook") {
    if (typeof b.connectorId !== "string") return "connectorId must be a string.";
    return { kind: b.kind, connectorId: b.connectorId };
  }
  return "kind must be imap, gmail or outlook.";
}
