// The gateway's view of the team (#285), from gateway.db: who owns routines, and which bots a run's starter sees.
import { TeamAccess } from "../auth/access.ts";
import type { AuthStore } from "../auth/store.ts";
import type { TeamInfo } from "../gateway.ts";

export function teamInfo(auth: AuthStore): TeamInfo {
  const accessOf = (personId: string | undefined): TeamAccess | undefined => {
    if (!auth.hasAccount()) return new TeamAccess({ kind: "local" }, auth);
    const account = auth.account(personId ?? auth.ownerId() ?? "");
    return account ? new TeamAccess({ kind: "person", id: account.id, role: account.role }, auth) : undefined;
  };
  return {
    // Records with no person are the first owner's, even after they hand the team over (#398).
    ownerId: () => auth.unrecordedOwnerId(),
    routineOwner: (routineId, botId) => accessOf(undefined)?.sharing("routine", routineId, botId).ownerId ?? undefined,
    // A removed person sees nothing.
    seesBot: (personId, botId) => accessOf(personId)?.bot(botId) ?? false,
  };
}
