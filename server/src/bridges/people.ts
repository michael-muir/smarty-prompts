// Who a bridged platform user is on the team (#319): their own claimed account, else the bridge's owner.
import type { Bridge } from "../types.ts";

/** The account a platform user's messages and answers act as: undefined only in local mode with no owner. */
export function senderOf(bridge: Bridge, userId: string): string | undefined {
  return bridge.people?.[userId] ?? bridge.ownerId ?? undefined;
}
