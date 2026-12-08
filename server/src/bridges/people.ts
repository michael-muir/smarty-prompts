// Who a bridged platform user is on the team (#319): their own claimed account, else the bridge's owner.
import type { Bridge, Role } from "../types.ts";

/** The account a platform user's messages and answers act as: undefined only in local mode with no owner. */
export function senderOf(bridge: Bridge, userId: string): string | undefined {
  return bridge.people?.[userId] ?? bridge.ownerId ?? undefined;
}

/**
 * Whether someone may answer a card in a run (FR-TEAM-3, as the app's own approval route decides): with no team
 * accounts, anyone the bridge allows; else the person who started the run, or the team's owner and admins when the
 * bot is shared. Pure: main.ts gathers the inputs.
 */
export function mayAnswerRun(a: {
  accounts: boolean;
  personId: string | undefined;
  /** Who started the run; undefined when nobody on a team did. */
  starter: string | undefined;
  role: Role | undefined;
  botShared: boolean;
}): boolean {
  if (!a.accounts) return true;
  if (a.personId === undefined || a.role === undefined) return false;
  if (a.starter === undefined || a.starter === a.personId) return true;
  return (a.role === "owner" || a.role === "admin") && a.botShared;
}
