// Who a request is (#160), decided from what it carries and the gateway's state. Pure: http.ts gathers the inputs.
import type { Role } from "../types.ts";
import type { Session } from "./store.ts";

export type Who =
  /** The desktop app's launch token (GATEWAY_TOKEN). */
  | { kind: "launch" }
  | { kind: "session"; session: Session }
  /** No credentials: only on the routes that hand them out, or a loopback gateway with no token and no account. */
  | { kind: "anonymous" };

export type AccessInput = {
  method: string;
  /** The route, without /api/v1. */
  path: string;
  launchTokenSet: boolean;
  launchTokenMatches: boolean;
  /** An Authorization: Bearer header was sent. */
  bearerGiven: boolean;
  /** The live device session the bearer token names, if any. */
  deviceSession: Session | undefined;
  /** The live browser session the cookie names, if any. */
  cookieSession: Session | undefined;
  /** The X-SmartyPrompts header, which a cross-site form can't add. */
  csrfHeader: boolean;
  /** Sent from and addressed to this computer. */
  fromLoopback: boolean;
  accountsExist: boolean;
};

export type Access = { allowed: true; who: Who } | { allowed: false; status: 401 | 403; error: string };

const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

/** The routes that make credentials, open to anyone; each checks its own conditions. */
export function isPublicRoute(method: string, path: string): boolean {
  if (method !== "POST") return false;
  return (
    path === "/auth/setup" ||
    path === "/auth/sign-in" ||
    path === "/pairing/redeem" ||
    path === "/auth/join" ||
    path === "/auth/invite"
  );
}

/**
 * Who is acting, for permissions (#283). "local" is everything that isn't a team account: the launch token, the
 * open loopback gateway, and a device paired before any account existed. It has the owner's rights, as today.
 */
export type Person = { kind: "local" } | { kind: "person"; id: string; role: Role };

export function personOf(who: Who, roleOf: (accountId: string) => Role | undefined): Person | undefined {
  if (who.kind !== "session" || who.session.accountId === undefined) return { kind: "local" };
  const role = roleOf(who.session.accountId);
  // A session whose account is gone is nobody.
  return role ? { kind: "person", id: who.session.accountId, role } : undefined;
}

/** Owners and admins invite and remove people. */
export function canManageTeam(p: Person): boolean {
  return p.kind === "local" || p.role === "owner" || p.role === "admin";
}

/** Only the owner changes roles. */
export function canChangeRoles(p: Person): boolean {
  return p.kind === "local" || p.role === "owner";
}

export function decideAccess(i: AccessInput): Access {
  if (i.launchTokenMatches) return { allowed: true, who: { kind: "launch" } };
  if (i.deviceSession) return { allowed: true, who: { kind: "session", session: i.deviceSession } };
  // A wrong bearer token is an error everywhere, even on the public routes.
  if (i.bearerGiven) return { allowed: false, status: 401, error: "Unauthorized" };
  if (i.cookieSession) {
    if (SAFE.has(i.method) || i.csrfHeader)
      return { allowed: true, who: { kind: "session", session: i.cookieSession } };
    return { allowed: false, status: 403, error: "Send the X-SmartyPrompts header with changes" };
  }
  if (isPublicRoute(i.method, i.path)) return { allowed: true, who: { kind: "anonymous" } };
  // Today's open loopback gateway, as long as nobody set a token or made an account.
  if (!i.launchTokenSet && !i.accountsExist && i.fromLoopback) return { allowed: true, who: { kind: "anonymous" } };
  return { allowed: false, status: 401, error: "Unauthorized" };
}
