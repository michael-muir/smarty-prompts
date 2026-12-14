// Connecting and reading mailboxes (#280): checks a new one signs in before it's saved, and gives the source for one.
import { randomUUID } from "node:crypto";
import type { ConnectionOptions } from "node:tls";
import type { Mailbox, NewMailbox, PublicMailbox } from "../types.ts";
import { GmailSource } from "./gmail.ts";
import { IMAP_PORT, ImapSource } from "./imap.ts";
import { OutlookSource } from "./outlook.ts";
import type { MailTokens } from "./rest.ts";
import { MailError, type MailSource } from "./source.ts";
import { connectorRef, MailboxError, type MailboxStore, passwordRef, publicMailbox } from "./store.ts";

/** How long adding or checking a mailbox waits for the server. */
export const CHECK_MS = 20_000;

export interface MailDeps {
  store: MailboxStore;
  /** The Gmail and Outlook connectors' tokens (#289, #290). */
  tokens: MailTokens;
  /**
   * Whether a connector exists and belongs to the mailbox's owner (#285), so a mailbox can't name one that doesn't,
   * or read someone else's mail through their connection.
   */
  hasConnector(id: string, ownerId: string): boolean;
  /**
   * The scopes a connector's sign-in granted (#385), or undefined when it didn't say. A Gmail or Outlook mailbox
   * whose connector lacks the send scope can't send replies until it's connected again (FR-MAIL-6).
   */
  grantedScopes?(connectorId: string): readonly string[] | undefined;
  now?: () => number;
  /** For tests: the emulators. */
  imapTls?: Pick<ConnectionOptions, "ca">;
  gmailBase?: string;
  graphBase?: string;
  fetch?: typeof fetch;
}

/** A mailbox's source. Throws MailError("signin") for an IMAP mailbox whose password is gone. */
export function sourceFor(d: MailDeps, m: Mailbox, password = d.store.password(m)): MailSource {
  const label = m.id;
  if (m.kind === "imap") {
    if (password === undefined || !m.host) {
      throw new MailError("signin", "The mailbox's password isn't saved any more. Remove it and connect it again.");
    }
    return new ImapSource({
      host: m.host,
      ...(m.port !== undefined ? { port: m.port } : {}),
      user: m.username ?? m.address,
      pass: password,
      ...(d.imapTls ? { tls: d.imapTls } : {}),
      label,
    });
  }
  const connectorId = m.secretRef.startsWith("connector:") ? m.secretRef.slice("connector:".length) : "";
  const rest = { connectorId, tokens: d.tokens, label, ...(d.fetch ? { fetch: d.fetch } : {}) };
  return m.kind === "gmail"
    ? new GmailSource({ ...rest, ...(d.gmailBase ? { base: d.gmailBase } : {}) })
    : new OutlookSource({ ...rest, ...(d.graphBase ? { base: d.graphBase } : {}) });
}

/** The scopes that let a mailbox send (#385): any one of them will do. */
export const SEND_SCOPES: Readonly<Record<"gmail" | "outlook", readonly string[]>> = {
  gmail: ["https://www.googleapis.com/auth/gmail.send", "https://mail.google.com/"],
  outlook: ["mail.send"],
};

export const RECONNECT_TO_SEND =
  "Reconnect the account to allow sending: it was connected before sending was asked for.";

/** Why a mailbox can't send replies (#385, FR-MAIL-6), in plain words; undefined when it can. */
export function cantSend(d: MailDeps, m: Mailbox): string | undefined {
  if (m.kind === "imap") {
    return m.smtpHost ? undefined : "Add the mailbox's SMTP server (Settings › Mailboxes) so replies can be sent.";
  }
  const connectorId = m.secretRef.startsWith("connector:") ? m.secretRef.slice("connector:".length) : "";
  const granted = d.grantedScopes?.(connectorId);
  // A sign-in that didn't list its scopes is given the benefit of the doubt; a refused send says so later.
  if (granted === undefined) return undefined;
  const have = new Set(granted.map((s) => s.toLowerCase()));
  return SEND_SCOPES[m.kind].some((s) => have.has(s.toLowerCase())) ? undefined : RECONNECT_TO_SEND;
}

/** A mailbox for the API, saying whether it can send (#385). */
export function mailboxView(d: MailDeps, m: Mailbox): PublicMailbox {
  return { ...publicMailbox(m), canSend: cantSend(d, m) === undefined };
}

/** Sets or clears an IMAP mailbox's SMTP server (#385). MailboxError for bad input. */
export function setSmtp(d: MailDeps, m: Mailbox, host: unknown, port: unknown): Mailbox {
  if (m.kind !== "imap") throw new MailboxError("Only IMAP mailboxes have an SMTP server.");
  if (host === undefined || host === null || host === "") {
    d.store.setSmtp(m.id, undefined);
    const { smtpHost: _h, smtpPort: _p, ...rest } = m;
    return rest;
  }
  const smtpHost = cleanHost(host);
  const smtpPort = port === undefined || port === null ? undefined : cleanPort(port);
  d.store.setSmtp(m.id, { host: smtpHost, ...(smtpPort !== undefined ? { port: smtpPort } : {}) });
  const { smtpPort: _old, ...rest } = m;
  return { ...rest, smtpHost, ...(smtpPort !== undefined ? { smtpPort } : {}) };
}

/** Checks a new mailbox signs in, then saves it. MailboxError for bad input, MailError when it can't sign in. */
export async function addMailbox(
  d: MailDeps,
  ownerId: string,
  input: NewMailbox,
  signal: AbortSignal,
): Promise<Mailbox> {
  const now = (d.now ?? Date.now)();
  const id = randomUUID();
  let candidate: Mailbox;
  let password: string | undefined;
  if (input.kind === "imap") {
    password = input.password;
    candidate = {
      id,
      ownerId,
      kind: "imap",
      address: cleanAddress(input.address),
      secretRef: passwordRef(id),
      host: cleanHost(input.host),
      ...(input.port !== undefined && input.port !== IMAP_PORT ? { port: cleanPort(input.port) } : {}),
      ...(input.username?.trim() ? { username: cleanText(input.username, "user name", 200) } : {}),
      ...(input.smtpHost?.trim() ? { smtpHost: cleanHost(input.smtpHost) } : {}),
      ...(input.smtpPort !== undefined ? { smtpPort: cleanPort(input.smtpPort) } : {}),
      createdAt: now,
    };
    if (typeof password !== "string" || password === "" || password.length > 1000) {
      throw new MailboxError("Give the mailbox's app password.");
    }
  } else {
    if (typeof input.connectorId !== "string" || !d.hasConnector(input.connectorId, ownerId)) {
      throw new MailboxError(`Connect your ${input.kind === "gmail" ? "Google" : "Microsoft"} account first.`);
    }
    candidate = {
      id,
      ownerId,
      kind: input.kind,
      address: "",
      secretRef: connectorRef(input.connectorId),
      createdAt: now,
    };
  }
  const source = sourceFor(d, candidate, password);
  const checkSignal = AbortSignal.any([signal, AbortSignal.timeout(CHECK_MS)]);
  let address: string;
  try {
    ({ address } = await source.check(checkSignal));
  } finally {
    await source.close?.().catch(() => undefined);
  }
  const mailbox: Mailbox = {
    ...candidate,
    address: candidate.kind === "imap" ? candidate.address : cleanAddress(address),
    checkedAt: (d.now ?? Date.now)(),
  };
  d.store.insert(mailbox, password);
  return mailbox;
}

/** Signs in to a saved mailbox again; records when it worked. */
export async function checkMailbox(d: MailDeps, m: Mailbox, signal: AbortSignal): Promise<Mailbox> {
  const source = sourceFor(d, m);
  try {
    await source.check(AbortSignal.any([signal, AbortSignal.timeout(CHECK_MS)]));
  } finally {
    await source.close?.().catch(() => undefined);
  }
  const at = (d.now ?? Date.now)();
  d.store.setChecked(m.id, at);
  return { ...m, checkedAt: at };
}

function cleanText(v: unknown, what: string, max: number): string {
  const t = typeof v === "string" ? v.trim() : "";
  if (t === "") throw new MailboxError(`Give the ${what}.`);
  if (t.length > max) throw new MailboxError(`The ${what} is ${max} characters at most.`);
  return t;
}

function cleanAddress(v: unknown): string {
  const a = cleanText(v, "email address", 254);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a)) throw new MailboxError("That email address doesn't look right.");
  return a;
}

/** A host name or IP address, without a scheme or port. */
function cleanHost(v: unknown): string {
  const h = cleanText(v, "mail server", 253).toLowerCase();
  if (!/^[a-z0-9.-]+$/.test(h) && !/^\[?[0-9a-f:]+\]?$/.test(h)) {
    throw new MailboxError("Give the mail server's name, like imap.example.com.");
  }
  return h;
}

function cleanPort(v: unknown): number {
  const p = Number(v);
  if (!Number.isInteger(p) || p < 1 || p > 65535) throw new MailboxError("The port is a number from 1 to 65535.");
  return p;
}
