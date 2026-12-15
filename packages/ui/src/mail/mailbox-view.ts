// What Settings › Mailboxes shows and sends (issue 282): the add dialog's form, its checks, and each row's line.
import type { MailboxKind, NewMailbox, PublicMailbox } from "../../../contracts/src/index.ts";

/** An account a Gmail or Outlook mailbox can use; `kind` undefined for a connected app that could be either. */
export interface MailAccount {
  id: string;
  name: string;
  kind?: "gmail" | "outlook";
}

/**
 * The accounts the add dialog offers: Google and Microsoft connections with the mail group (issue 289, issue 290),
 * named by their address, then the other connected apps.
 */
export function mailAccounts(
  own: readonly { id: string; provider: string; name: string; groups?: readonly string[]; account?: string }[],
  apps: readonly { id: string; name: string }[],
): MailAccount[] {
  const mail = own
    .filter((c) => (c.provider === "google" || c.provider === "microsoft") && c.groups?.includes("mail"))
    .map((c) => ({
      id: c.id,
      name: c.account ? `${c.account} (${c.name})` : c.name,
      kind: c.provider === "google" ? ("gmail" as const) : ("outlook" as const),
    }));
  return [...mail, ...apps.map((a) => ({ id: a.id, name: a.name }))];
}

/** The accounts for one kind: its own, and the connected apps. */
export const accountsFor = (accounts: readonly MailAccount[], kind: "gmail" | "outlook"): MailAccount[] =>
  accounts.filter((a) => a.kind === undefined || a.kind === kind);

export const KIND_NAMES: Record<MailboxKind, string> = { imap: "IMAP", gmail: "Gmail", outlook: "Outlook" };

export interface MailboxForm {
  kind: MailboxKind;
  address: string;
  host: string;
  port: string;
  username: string;
  password: string;
  connectorId: string;
  /** IMAP only, optional (issue 387): where email bridge replies are sent. */
  smtpHost: string;
  smtpPort: string;
}

export const emptyMailbox = (): MailboxForm => ({
  kind: "imap",
  address: "",
  host: "",
  port: "993",
  username: "",
  password: "",
  connectorId: "",
  smtpHost: "",
  smtpPort: "465",
});

export interface MailboxProblems {
  address?: string;
  host?: string;
  port?: string;
  password?: string;
  connectorId?: string;
  smtpHost?: string;
  smtpPort?: string;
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
  return { ...out, ...smtpProblems(f.smtpHost, f.smtpPort, false) };
}

/** What's wrong with an SMTP server (issue 387): optional on add (empty means none), needed when set on a row. */
export function smtpProblems(
  host: string,
  port: string,
  required: boolean,
): Pick<MailboxProblems, "smtpHost" | "smtpPort"> {
  const out: Pick<MailboxProblems, "smtpHost" | "smtpPort"> = {};
  const h = host.trim();
  if (h === "") {
    if (required) out.smtpHost = "Give the SMTP server, like smtp.example.com.";
    return out;
  }
  if (/[/:\s]/.test(h)) out.smtpHost = "Just the server's name, like smtp.example.com.";
  const n = Number(port);
  if (!Number.isInteger(n) || n < 1 || n > 65535) out.smtpPort = "A port is a number, usually 465 or 587.";
  return out;
}

/** Why a mailbox can't send email bridge replies (issue 385, FR-MAIL-6), with what to do; undefined when it can. */
export function sendProblem(m: PublicMailbox): string | undefined {
  if (m.canSend !== false) return undefined;
  if (m.kind === "imap") return "Add an SMTP server so email bridges can reply from it.";
  const where = m.kind === "gmail" ? "Google" : "Microsoft";
  return `Reconnect to allow sending: connect the ${where} account again in Settings › Connected apps.`;
}

export function mailboxToNew(f: MailboxForm): NewMailbox {
  if (f.kind !== "imap") return { kind: f.kind, connectorId: f.connectorId };
  const username = f.username.trim();
  const smtpHost = f.smtpHost.trim();
  return {
    kind: "imap",
    address: f.address.trim(),
    host: f.host.trim(),
    port: Number(f.port),
    ...(username ? { username } : {}),
    password: f.password,
    ...(smtpHost ? { smtpHost, smtpPort: Number(f.smtpPort) } : {}),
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
