// Whether a platform user is on a bridge's allow list (FR-MSG-7). Email bridges (#386) also take whole domains as
// `@example.com` and compare addresses without case. Pure.
import type { Bridge } from "../types.ts";

/** Whether `userId` is on the allow list: exactly, or for email by address or `@domain`. */
export function onAllowList(bridge: Pick<Bridge, "kind" | "allow">, userId: string): boolean {
  if (bridge.allow.includes(userId)) return true;
  if (bridge.kind !== "email") return false;
  const address = userId.trim().toLowerCase();
  const at = address.lastIndexOf("@");
  if (at <= 0) return false;
  const domain = address.slice(at);
  return bridge.allow.some((entry) => {
    const e = entry.trim().toLowerCase();
    return e === address || e === domain;
  });
}
