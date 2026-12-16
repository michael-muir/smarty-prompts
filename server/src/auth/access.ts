// Who a request is (#160), decided from what it carries and the gateway's state. Pure: http.ts gathers the inputs.
import type { OwnedKind, Role, Sharing } from "../types.ts";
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

/** Gateway-wide settings (model keys, sandboxes, integrations, skills): the team's owner and admins. */
export const canChangeGateway = canManageTeam;

/** Share a gateway-wide connection with the team, or stop sharing it (#309): the team's owner and admins. */
export const canShareConnection = canChangeGateway;

// Ownership and sharing (#284): the one place that decides who may see, use, change or share something.

/** See and use: the owner, or anyone on the team when it's shared. */
export function canSee(p: Person, r: Sharing): boolean {
  return p.kind === "local" || r.ownerId === p.id || r.visibility === "team";
}

/** Change its settings: the owner, or the team's owner and admins when it's shared. */
export function canEdit(p: Person, r: Sharing): boolean {
  if (p.kind === "local" || r.ownerId === p.id) return true;
  return r.visibility === "team" && (p.role === "owner" || p.role === "admin");
}

/** Share, unshare or delete it: only its owner. */
export function canAdmin(p: Person, r: Sharing): boolean {
  return p.kind === "local" || r.ownerId === p.id;
}

/**
 * Whether a person's change to a team bot is made at once (#399) rather than proposed: the bot's owner and the
 * team's owner and admins always, members only when the team lets them (`membersEditTeamBots`).
 */
export function canEditDirectly(p: Person, bot: { ownerId?: string }, membersEditTeamBots: boolean): boolean {
  if (p.kind === "local" || p.role === "owner" || p.role === "admin") return true;
  return bot.ownerId === p.id || membersEditTeamBots;
}

export interface OwnershipLookup {
  ownership(kind: OwnedKind, id: string): Sharing | undefined;
  /**
   * Who owns everything with no stored owner (how existing data migrates): the team's first owner, who keeps it
   * when they hand the team over (#398).
   */
  unrecordedOwnerId(): string | undefined;
}

export type Level = "see" | "edit" | "admin";

const allows = (level: Level, p: Person, r: Sharing): boolean =>
  level === "see" ? canSee(p, r) : level === "edit" ? canEdit(p, r) : canAdmin(p, r);

/**
 * One person's view of what they may do, for a request or a stream. Something inside a bot (its computer,
 * routines, library items) also needs the bot to be visible: losing the bot loses everything in it.
 */
export class TeamAccess {
  readonly person: Person;
  private readonly lookup: OwnershipLookup | undefined;
  /** Whose new things are, when not this person's: an approved proposal's are its proposer's (#399). */
  private readonly maker: string | undefined;

  constructor(person: Person, lookup: OwnershipLookup | undefined, maker?: string) {
    this.person = person;
    this.lookup = lookup;
    this.maker = maker;
  }

  /** Who owns what this person makes: their account, or the team's owner in local mode (null with no accounts). */
  ownerForNew(): string | null {
    if (this.maker !== undefined) return this.maker;
    return this.person.kind === "person" ? this.person.id : (this.lookup?.unrecordedOwnerId() ?? null);
  }

  /** The same view with admin rights, for a change to a team bot this person may make or approve (#399). */
  asTeamBotEditor(maker?: string): TeamAccess {
    const person: Person = this.person.kind === "person" ? { ...this.person, role: "admin" } : this.person;
    // The team's owner keeps that role: some checks (connections) are for the owner alone.
    const kept = this.person.kind === "person" && this.person.role === "owner" ? this.person : person;
    return new TeamAccess(kept, this.lookup, maker);
  }

  sharing(kind: OwnedKind, id: string, botId?: string): Sharing {
    const stored = this.lookup?.ownership(kind, id);
    if (stored) return stored;
    if (kind === "bot" || kind === "room" || botId === undefined) {
      return { ownerId: this.lookup?.unrecordedOwnerId() ?? null, visibility: "private" };
    }
    const bot = this.sharing("bot", botId);
    // A bot's library follows the bot unless an item says otherwise; its computer and routines start private.
    return { ownerId: bot.ownerId, visibility: kind === "library" ? bot.visibility : "private" };
  }

  bot(botId: string, level: Level = "see"): boolean {
    return allows(level, this.person, this.sharing("bot", botId));
  }

  computer(botId: string, level: Level = "see"): boolean {
    return this.bot(botId) && allows(level, this.person, this.sharing("computer", botId, botId));
  }

  routine(routineId: string, botId: string, level: Level = "see"): boolean {
    return this.bot(botId) && allows(level, this.person, this.sharing("routine", routineId, botId));
  }

  libraryItem(botId: string, itemId: string, level: Level = "see"): boolean {
    return this.bot(botId) && allows(level, this.person, this.sharing("library", `${botId}/${itemId}`, botId));
  }

  /**
   * Use a gateway-wide connection (Composio, Pipedream, an API source, Google or Microsoft) in a run (#309): the
   * team's owner always, as before teams; anyone else only when it's shared with the team.
   */
  connection(shared: boolean | undefined): boolean {
    return this.person.kind === "local" || this.person.role === "owner" || shared === true;
  }

  /** A group chat: its own owner and visibility decide; its bots answer there for whoever its owner let in. */
  room(roomId: string, level: Level = "see"): boolean {
    return allows(level, this.person, this.sharing("room", roomId));
  }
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
