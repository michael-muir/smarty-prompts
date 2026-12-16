// The team's name, settings, invites and ownership (#398): `GET`/`PUT /team`, `POST /team/owner`, invites. Returns
// undefined for any other /team route, which http.ts handles (people and roles).
import { canChangeRoles, canManageTeam, type Person } from "../auth/access.ts";
import type { AuthStore } from "../auth/store.ts";
import { cantSend, type MailDeps } from "../mail/mailboxes.ts";
import { type SendDeps, sendMessage, simpleHtml } from "../mail/send.ts";
import { MailError } from "../mail/source.ts";
import { INVITE_DAYS, type NewInvite, type TeamSettings, type TeamState } from "../types.ts";
import { dataOwner, mailboxKey } from "./owner.ts";

export interface TeamRouteDeps {
  auth: AuthStore;
  person: Person;
  /** Where invite links point: the gateway's public address. */
  gateway: string;
  mail?: MailDeps & SendDeps;
  signal: AbortSignal;
}

export type TeamReply = { status: number; body: unknown };

/** Addresses on one invite request, at most. */
export const MAX_INVITE_EMAILS = 20;
const EMAIL = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;

const fail = (status: number, error: string): TeamReply => ({ status, body: { error } });

/** Whether this person may invite, given the team's settings. */
export function canInvite(p: Person, settings: TeamSettings): boolean {
  return canManageTeam(p) || !settings.invitesByAdminsOnly;
}

export async function teamRoute(
  d: TeamRouteDeps,
  method: string,
  parts: readonly string[],
  body: Record<string, unknown>,
): Promise<TeamReply | undefined> {
  const { auth, person } = d;
  const me = person.kind === "person" ? person.id : undefined;
  if (parts.length === 1 && method === "GET") {
    const state: TeamState = {
      name: auth.teamName(),
      settings: auth.teamSettings(),
      people: auth.people(),
      invites: canManageTeam(person) ? auth.invites() : me ? auth.invites(me) : [],
    };
    return { status: 200, body: state };
  }
  if (parts.length === 1 && method === "PUT") return putTeam(d, body);
  if (parts[1] === "owner" && parts.length === 2 && method === "POST") {
    if (person.kind !== "person" || person.role !== "owner") {
      return fail(403, "Only the owner can hand the team over.");
    }
    if (typeof body.userId !== "string") return fail(400, "userId is required");
    return { status: 200, body: auth.transferOwnership(body.userId) };
  }
  if (parts[1] !== "invites") return undefined;
  if (parts.length === 2 && method === "POST") return invite(d, body);
  const id = parts[2];
  // Revoking an invite and copying its link again (#412) are for whoever may revoke it.
  const mayHandle = (verb: string): TeamReply | undefined =>
    canManageTeam(person) || (me !== undefined && id !== undefined && auth.inviteCreator(id) === me)
      ? undefined
      : fail(403, `Only owners and admins can ${verb} invites.`);
  if (parts.length === 3 && method === "DELETE" && id) {
    const refused = mayHandle("revoke");
    if (refused) return refused;
    if (!auth.revokeInvite(id)) return fail(404, "No open invite with that id");
    return { status: 204, body: undefined };
  }
  if (parts.length === 4 && parts[3] === "link" && method === "POST" && id) {
    const refused = mayHandle("copy links to");
    if (refused) return refused;
    // Only the token's hash is kept, so the link is a fresh token for the same invite; the old one stops working.
    const made = auth.reissueInvite(id);
    if (!made) return fail(404, "No open invite with that id");
    const reply: NewInvite = { ...made, url: joinUrl(d.gateway, made.token) };
    return { status: 200, body: reply };
  }
  return undefined;
}

function putTeam(d: TeamRouteDeps, body: Record<string, unknown>): TeamReply {
  const { auth, person } = d;
  if (!canManageTeam(person)) return fail(403, "Only owners and admins can change the team.");
  const patch: Partial<TeamSettings> = {};
  for (const key of ["invitesByAdminsOnly", "membersEditTeamBots"] as const) {
    if (body[key] === undefined) continue;
    if (typeof body[key] !== "boolean") return fail(400, `${key} must be true or false`);
    patch[key] = body[key];
  }
  if (body.inviteMailboxId !== undefined) {
    // The mailbox sends as its owner, so only the team's owner picks one of their own.
    if (!canChangeRoles(person)) return fail(403, "Only the owner can choose the mailbox invites come from.");
    if (body.inviteMailboxId === null) patch.inviteMailboxId = null;
    else {
      if (typeof body.inviteMailboxId !== "string") return fail(400, "inviteMailboxId must be a mailbox id or null");
      const owner = dataOwner(person.kind === "person" ? person.id : undefined, auth.unrecordedOwnerId());
      const mailbox = d.mail?.store.get(mailboxKey(owner), body.inviteMailboxId);
      if (!d.mail || !mailbox) return fail(400, "That mailbox isn't connected. Add it in Settings › Mailboxes first.");
      const why = cantSend(d.mail, mailbox);
      if (why) return fail(400, why);
      patch.inviteMailboxId = mailbox.id;
    }
  }
  if (body.name !== undefined) {
    if (typeof body.name !== "string") return fail(400, "name must be text");
    auth.setTeamName(body.name);
  }
  const settings = Object.keys(patch).length ? auth.setTeamSettings(patch) : auth.teamSettings();
  return { status: 200, body: { name: auth.teamName(), settings } };
}

async function invite(d: TeamRouteDeps, body: Record<string, unknown>): Promise<TeamReply> {
  const { auth, person } = d;
  const settings = auth.teamSettings();
  if (!canInvite(person, settings)) return fail(403, "Only owners and admins can invite people.");
  const role = body.role ?? "member";
  if (role !== "member" && role !== "admin") return fail(400, "role must be admin or member");
  // Making admins is for those who manage the team, even when members may invite.
  if (role === "admin" && !canManageTeam(person)) return fail(403, "Only owners and admins can invite admins.");
  const days = body.expiresInDays ?? INVITE_DAYS.default;
  if (typeof days !== "number" || !Number.isInteger(days) || days < INVITE_DAYS.min || days > INVITE_DAYS.max) {
    return fail(400, `expiresInDays must be a whole number from ${INVITE_DAYS.min} to ${INVITE_DAYS.max}`);
  }
  const by = person.kind === "person" ? person.id : undefined;
  if (body.emails === undefined) {
    const { invite, token } = auth.newInvite(by, { role, days });
    const made: NewInvite = { invite, token, url: joinUrl(d.gateway, token) };
    return { status: 201, body: made };
  }
  const emails = parseEmails(body.emails);
  if (typeof emails === "string") return fail(400, emails);
  const mailbox = settings.inviteMailboxId ? d.mail?.store.byId(settings.inviteMailboxId) : undefined;
  const inviter = by ? (auth.account(by)?.name ?? "Someone") : "Someone";
  const team = auth.teamName();
  const invites: NewInvite[] = [];
  for (const email of emails) {
    const { invite, token } = auth.newInvite(by, { role, days, email });
    const url = joinUrl(d.gateway, token);
    let sendError: string | undefined;
    if (d.mail && mailbox) {
      try {
        const text = inviteText(inviter, team, url, invite.expiresAt);
        await sendMessage(
          d.mail,
          mailbox,
          { from: mailbox.address, to: email, subject: `Join ${team} on SmartyPrompts`, text, html: simpleHtml(text) },
          d.signal,
        );
        auth.markInviteEmailed(invite.id);
        invite.sentBy = "email";
      } catch (err) {
        if (d.signal.aborted) throw err;
        sendError = err instanceof MailError ? err.message : "The invite couldn't be sent.";
        // The address is personal; the invite id is enough to find it.
        console.warn(`Invite ${invite.id} couldn't be emailed (${err instanceof Error ? err.message : "error"}).`);
      }
    }
    invites.push({ invite, token, url, ...(sendError ? { sendError } : {}) });
  }
  return { status: 201, body: { invites } };
}

/** Distinct, valid addresses, or what's wrong with them. */
export function parseEmails(value: unknown): string[] | string {
  if (!Array.isArray(value) || !value.length) return "emails must be a list of addresses";
  const out: string[] = [];
  for (const v of value) {
    const email = typeof v === "string" ? v.trim() : "";
    if (!EMAIL.test(email) || email.length > 254) return `${email || "An address"} isn't an email address.`;
    if (!out.some((o) => o.toLowerCase() === email.toLowerCase())) out.push(email);
  }
  if (out.length > MAX_INVITE_EMAILS) return `Invite at most ${MAX_INVITE_EMAILS} people at once.`;
  return out;
}

const joinUrl = (gateway: string, token: string) => `${gateway}/#join=${token}`;

function inviteText(inviter: string, team: string, url: string, expiresAt: string): string {
  const until = expiresAt.slice(0, 10);
  return `${inviter} invited you to join ${team} on SmartyPrompts.\n\n[Join the team](${url})\n\nThe link works once, until ${until}.`;
}
