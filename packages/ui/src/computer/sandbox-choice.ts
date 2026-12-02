// Where bots' computers run (issue 170): pure helpers for Settings › Computer and the bot panel's move dialog.
import type { SandboxOptionView } from "../../../client/src/gateway-client.ts";

/** A provider's key state, as its row says it ("" for those that need none). */
export function keyState(o: SandboxOptionView): string {
  if (!o.needsKey) return "";
  return o.hasKey ? "Key saved" : "Needs a key";
}

/** Whether a bot can move to this provider now, or why not. */
export function canMoveTo(
  o: SandboxOptionView,
  current: string | undefined,
): { ok: true } | { ok: false; why: string } {
  if (o.id === current) return { ok: false, why: "Runs here now" };
  if (o.needsKey && !o.hasKey) return { ok: false, why: "Add its key in Settings › Computer" };
  return { ok: true };
}

/** The confirm step's text. */
export const moveText = (provider: string) =>
  `Files move to ${provider}. The bot can't work until the move is done; this can take a few minutes.`;

/** A provider's name, by id. */
export const labelOf = (options: readonly SandboxOptionView[], id: string | undefined) =>
  options.find((o) => o.id === id)?.label ?? id ?? "";
