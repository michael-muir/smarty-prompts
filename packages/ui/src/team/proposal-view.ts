// Team bots in words (issue 402): who adds and decides, what a proposal would change, and a proposed edit's note.
import type { Account, Proposal, ProposalStatus, PublicBot } from "../../../contracts/src/index.ts";

/** What the app says when a change became a proposal; the client throws it with status 202. */
export const PROPOSED_TEXT = "Proposed, waiting for review.";

/** An error's words after `prefix`, or the proposal note when the change was proposed rather than refused. */
export function failText(prefix: string, err: unknown): string {
  if (isProposed(err)) return PROPOSED_TEXT;
  return `${prefix}: ${err instanceof Error ? err.message : String(err)}`;
}

export const isProposed = (err: unknown): boolean =>
  typeof err === "object" && err !== null && "status" in err && err.status === 202;

/** Only the bot's owner adds it to the team, and only once. */
export const canAddToTeam = (me: Account | null | undefined, bot: PublicBot): boolean =>
  !!me && !bot.team && bot.sharing?.ownerId === me.id;

/** The bot's owner and the team's owner and admins decide its proposals and manage its team memory. */
export const decidesFor = (me: Account | null | undefined, bot: PublicBot): boolean =>
  !!me && (me.role === "owner" || me.role === "admin" || bot.ownerId === me.id);

export const STATUS_LABEL: Record<ProposalStatus, string> = {
  pending: "Waiting for review",
  approved: "Approved",
  rejected: "Rejected",
};

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/** What the proposal would change, in a few words. */
export function proposalSummary(p: Proposal): string {
  const { method, path, body } = p.change;
  const [head, id] = path.split("/");
  if (head === "" || head === undefined) {
    const name = str(body.name);
    if (name) return `Rename to ${name}`;
    if (body.avatar) return "Change its look";
    if (body.model !== undefined || body.provider !== undefined) return "Change its model";
    if (body.roles !== undefined || body.approvals !== undefined) return "Change its model roles";
    if (body.voice !== undefined) return "Change its voice";
    return "Change its settings";
  }
  if (head === "routines") {
    const name = str(body.name);
    if (method === "POST" && !id) return name ? `Add the routine ${name}` : "Add a routine";
    if (method === "DELETE") return "Delete a routine";
    if (body.paused === true) return "Pause a routine";
    if (body.paused === false) return "Resume a routine";
    return name ? `Change the routine ${name}` : "Change a routine";
  }
  if (head === "sandbox") return "Move its computer";
  if (head === "memory" && id === "promote") {
    const n = Array.isArray(body.factIds) ? body.factIds.length : 0;
    return n === 1 ? "Share 1 fact with the team" : `Share ${n} facts with the team`;
  }
  return "Change the bot";
}

/** Pending first, then the newest. */
export function sortProposals(list: readonly Proposal[]): Proposal[] {
  return [...list].sort(
    (a, b) => Number(b.status === "pending") - Number(a.status === "pending") || b.createdAt - a.createdAt,
  );
}

/** "Mia · Waiting for review" for deciders; a member sees just the status of their own. */
export function proposalLine(p: Proposal, by: string | undefined, showBy: boolean): string {
  return showBy ? `${by ?? "Someone"} · ${STATUS_LABEL[p.status]}` : STATUS_LABEL[p.status];
}
