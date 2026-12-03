// What Settings › Mailboxes shows and sends (issue 282): the add dialog's form, its checks, and each row's line.
import type { MailboxKind, NewMailbox, PublicMailbox } from "../../../contracts/src/index.ts";

export const KIND_NAMES: Record<MailboxKind, string> = { imap: "IMAP", gmail: "Gmail", outlook: "Outlook" };

export interface MailboxForm {
  kind: MailboxKind;
  address: string;
  host: string;
  port: string;
  username: string;
  password: string;
  connectorId: string;
}

export const emptyMailbox = (): MailboxForm => ({
  kind: "imap",
  address: "",
  host: "",
  port: "993",
  username: "",
  password: "",
  connectorId: "",
});

export interface MailboxProblems {
  address?: string;
  host?: string;
  port?: string;
  password?: string;
  connectorId?: string;
}

/** What's wrong with the form, field by field; the gateway checks again, and signs in. */
export function mailboxProblems(f: MailboxForm): MailboxProblems {
  const out: MailboxProblems = {};
  if (f.kind !== "imap") {
    if (f.connectorId === "") out.connectorId = `Pick the ${f.kind === "gmail" ? "Google" : "Microsoft"} account.`;
    return out;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.address.trim())) out.address = "Give the mailbox's email address.";
  const host = f.host.trim();
  if (host === "") out.host = "Give the IMAP server, like imap.example.com.";
  else if (/[/:\s]/.test(host)) out.host = "Just the server's name, like imap.example.com.";
  const port = Number(f.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) out.port = "A port is a number, usually 993.";
  if (f.password === "") out.password = "Give the app password.";
  return out;
}

export function mailboxToNew(f: MailboxForm): NewMailbox {
  if (f.kind !== "imap") return { kind: f.kind, connectorId: f.connectorId };
  const username = f.username.trim();
  return {
    kind: "imap",
    address: f.address.trim(),
    host: f.host.trim(),
    port: Number(f.port),
    ...(username ? { username } : {}),
    password: f.password,
  };
}

/** "Checked 5 min ago", short. */
export function checkedText(at: number | undefined, now: number): string {
  if (at === undefined) return "Not checked yet";
  const min = Math.round((now - at) / 60_000);
  if (min < 1) return "Checked just now";
  if (min < 60) return `Checked ${min} min ago`;
  const hours = Math.round(min / 60);
  if (hours < 24) return `Checked ${hours} h ago`;
  return `Checked ${new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
}

/** A mailbox's line under its address: "IMAP · imap.example.com · Checked 5 min ago". */
export function mailboxLine(m: PublicMailbox, now: number): string {
  return [KIND_NAMES[m.kind], m.kind === "imap" ? m.host : undefined, checkedText(m.checkedAt, now)]
    .filter(Boolean)
    .join(" · ");
}
