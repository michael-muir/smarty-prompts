// Settings › Team's words and rules (issue 402) as pure functions: who may do what, last activity, invites, usage by person.
import type { Account, InviteSummary, NewInvite, TeamSettings } from "../../../contracts/src/index.ts";
import { INVITE_DAYS } from "../../../contracts/src/index.ts";

export const manages = (me: Account): boolean => me.role === "owner" || me.role === "admin";

/** Owners change anyone's role but their own; admins change nobody's (the gateway decides, this hides the control). */
export const canChangeRole = (me: Account, p: Account): boolean => me.role === "owner" && p.role !== "owner";

/** The owner removes anyone else; an admin removes members. */
export const canRemove = (me: Account, p: Account): boolean =>
  p.id !== me.id && p.role !== "owner" && (me.role === "owner" || (me.role === "admin" && p.role === "member"));

export const canTransfer = (me: Account, p: Account): boolean => me.role === "owner" && p.id !== me.id;

/** Whether this person may invite, as the gateway decides (issue 398). */
export const canInvite = (me: Account, settings: TeamSettings | undefined): boolean =>
  manages(me) || settings?.invitesByAdminsOnly === false;

/** Addresses typed into the invite box: separated by commas, semicolons, spaces or new lines; repeats dropped. */
export function splitEmails(text: string): string[] {
  const out: string[] = [];
  for (const part of text.split(/[\s,;]+/)) {
    const email = part.trim();
    if (email && !out.some((o) => o.toLowerCase() === email.toLowerCase())) out.push(email);
  }
  return out;
}

const EMAIL = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;

/** What's wrong with the typed addresses, if anything. */
export function emailsProblem(emails: readonly string[]): string | undefined {
  const bad = emails.find((e) => !EMAIL.test(e));
  if (bad) return `${bad} isn't an email address.`;
  if (emails.length > 20) return "Invite at most 20 people at once.";
  return undefined;
}

/** The expiry choices: 1 to 30 days. */
export const EXPIRY_DAYS: readonly number[] = [1, 3, INVITE_DAYS.default, 14, INVITE_DAYS.max];

export const daysLabel = (n: number): string => (n === 1 ? "1 day" : `${n} days`);

const day = (iso: string, locale?: string) =>
  new Date(iso).toLocaleDateString(locale, { month: "short", day: "numeric" });

/** "Active now", "5 min ago", "3 h ago", "Yesterday", "Dec 1", or "Not seen yet". */
export function lastActiveLabel(iso: string | undefined, now: number, locale?: string): string {
  if (!iso) return "Not seen yet";
  const ms = now - Date.parse(iso);
  if (!Number.isFinite(ms)) return "Not seen yet";
  const min = Math.floor(ms / 60_000);
  if (min < 2) return "Active now";
  if (min < 60) return `Active ${min} min ago`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `Active ${hours} h ago`;
  if (hours < 48) return "Active yesterday";
  return `Active ${day(iso, locale)}`;
}

/** One line under an invite: for whom, as what, and until when (or that it expired). */
export function inviteLine(i: InviteSummary, locale?: string): string {
  const role = i.role === "admin" ? "Admin" : "Member";
  const how = i.sentBy === "email" ? "emailed" : "link";
  const when = i.expired ? `expired ${day(i.expiresAt, locale)}` : `works until ${day(i.expiresAt, locale)}`;
  return `${role} · ${how} · ${when}`;
}

// The gateway keeps only a hash of each invite's token. A link made in this session is copied as is; any other is
// made afresh (issue 412), which stops the old one working. Kept for the app's life, not saved anywhere.
const links = new Map<string, string>();

export function rememberInvites(made: readonly NewInvite[]): void {
  for (const m of made) links.set(m.invite.id, m.url);
}

export const inviteLink = (id: string): string | undefined => links.get(id);

/** Usage by person, in the order given, named, with "You" for me; unknown ids (people who left) read "Someone". */
export function personUsageRows<T extends { personId: string }>(
  rows: readonly T[],
  people: readonly Account[],
  meId: string | undefined,
): (T & { name: string; me: boolean; avatar: string })[] {
  return rows.map((r) => {
    const me = r.personId === meId;
    const known = people.find((p) => p.id === r.personId)?.name;
    // The avatar keeps the person's own initials, "You" included.
    return { ...r, name: me ? "You" : (known ?? "Someone who left"), me, avatar: known ?? "?" };
  });
}

/** What Add to team sends (issue 412): the names kept when they're known, else keep-all or keep-none. */
export function keepSecretsArg(
  count: number,
  names: readonly string[],
  keepAll: boolean,
  kept: ReadonlySet<string>,
): boolean | string[] {
  if (names.length) return names.length === kept.size ? true : names.filter((n) => kept.has(n));
  return count > 0 ? keepAll : true;
}
