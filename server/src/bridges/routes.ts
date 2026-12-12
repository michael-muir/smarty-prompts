// The /bridges routes (#318, #319): list, add (credentials checked first), check, change, share, remove, link chats
// to bots, and claim a platform user as yourself. Only the owner changes a bridge. No answer holds a token.
import { canAdmin, canSee, type Person } from "../auth/access.ts";
import { BRIDGE_KINDS, type Bridge, type BridgeKind, type NewBridge, type PublicBridge } from "../types.ts";
import { BridgeAuthError, BridgeError } from "./adapter.ts";
import type { BridgeManager } from "./manager.ts";
import { type BridgeStore, BridgeStoreError } from "./store.ts";

export interface RouteAnswer {
  status: number;
  body: unknown;
}

export interface BridgeCaller {
  person: Person;
  /** Who owns what this caller adds (null in local mode). */
  ownerId: string | null;
  /** Whether the caller can see a bot: links go only to those. */
  seesBot(botId: string): boolean;
}

/**
 * Answers a /bridges request. `rest` follows /bridges; `signal` fires when the request closes.
 *
 *   GET    /bridges                          the bridges the caller can see, each with its status
 *   GET    /bridges/apps                     the apps this gateway can bridge, with their fields (BridgeApp[])
 *   POST   /bridges/apps/:kind/link          {config} -> {qr: data URL}; 404 when the app has no QR link (#357)
 *   POST   /bridges                          {kind, name, secrets, config?, allow?} -> 201; 400 bad input, 502 refused
 *   PATCH  /bridges/:id                      {name?, allow?, visibility?} (owner only)
 *   PUT    /bridges/:id/people/:userId       claims an allowed platform user as the caller; DELETE forgets it
 *   POST   /bridges/:id/check                {secrets?, config?} -> the bridge, checked again and restarted
 *   DELETE /bridges/:id                      -> 204, with its tokens (owner only)
 *   PUT    /bridges/:id/links/:chatId        {botId, threadId?, chatName?} -> the bridge
 *   DELETE /bridges/:id/links/:chatId        -> the bridge
 *
 * Each bridge's owner also gets `recentChats`, the unlinked chats allowed people wrote in (#344), to link from.
 */
export async function bridgeRoute(
  m: BridgeManager,
  store: BridgeStore,
  who: BridgeCaller,
  method: string,
  rest: readonly string[],
  body: unknown,
  signal: AbortSignal,
): Promise<RouteAnswer> {
  // Who wrote in which unlinked chat is for the owner, who links chats; others see the bridge without it.
  const view = (b: Bridge): PublicBridge => {
    const v = m.view(b);
    if (canAdmin(who.person, b)) return v;
    const { recentChats: _owner, ...others } = v;
    return others;
  };
  try {
    // The apps this gateway can bridge and their add form's fields (#351). Bridge ids are UUIDs, never "apps".
    if (rest.length === 1 && rest[0] === "apps" && method === "GET") return { status: 200, body: m.apps() };
    // A QR code to link a number before adding its bridge (#357; Signal). The adapter applies its address rules.
    if (rest.length === 3 && rest[0] === "apps" && rest[2] === "link" && method === "POST") {
      const config = record(obj(body)?.config ?? {});
      if (config === null) return bad("config must be an object of strings.");
      const qr = await m.linkQr(rest[1] ?? "", config, signal);
      if (qr === undefined) return { status: 404, body: { error: "This app can't be linked by QR code here." } };
      return { status: 200, body: { qr } };
    }
    if (rest.length === 0 && method === "GET") {
      return {
        status: 200,
        body: store
          .list()
          .filter((b) => canSee(who.person, b))
          .map(view),
      };
    }
    if (rest.length === 0 && method === "POST") {
      const input = readNewBridge(body);
      if (typeof input === "string") return bad(input);
      return { status: 201, body: view(await m.add(input, who.ownerId, signal)) };
    }
    const bridge = rest[0] ? store.get(rest[0]) : undefined;
    if (!bridge || !canSee(who.person, bridge)) return { status: 404, body: { error: "There's no such bridge." } };
    if (rest.length === 1 && method === "DELETE") {
      if (!canAdmin(who.person, bridge)) return forbidden();
      await m.remove(bridge.id);
      return { status: 204, body: undefined };
    }
    // A team member says which allowed platform user they are (#319); their runs then use their own memory and
    // secrets. Only for themselves: nobody can make another person's account answer.
    if (rest.length === 3 && rest[1] === "people") {
      const userId = rest[2] ?? "";
      if (method === "PUT") {
        if (who.person.kind !== "person") return bad("Sign in to a team account to say which user is you.");
        const claimed = bridge.people?.[userId];
        if (claimed !== undefined && claimed !== who.person.id)
          return { status: 409, body: { error: "Someone else already said that user is them. Ask the owner." } };
        return { status: 200, body: view(store.claim(bridge.id, userId, who.person.id)) };
      }
      if (method === "DELETE") {
        const mine = who.person.kind === "person" && bridge.people?.[userId] === who.person.id;
        if (!mine && !canAdmin(who.person, bridge)) return forbidden();
        return { status: 200, body: view(store.unclaim(bridge.id, userId)) };
      }
    }
    // FR-MSG-8: only the owner changes a bridge, even a shared one.
    if (!canAdmin(who.person, bridge)) return forbidden();
    if (rest.length === 1 && method === "PATCH") {
      const b = obj(body);
      if (!b) return bad("Send the change as a JSON object.");
      if (b.name !== undefined && typeof b.name !== "string") return bad("name must be a string.");
      const allow = b.allow === undefined ? undefined : strings(b.allow);
      if (allow === null) return bad("allow must be a list of user ids.");
      const visibility = b.visibility === "private" ? "private" : b.visibility === "team" ? "team" : undefined;
      if (b.visibility !== undefined && !visibility) return bad("visibility must be private or team.");
      const change: Parameters<BridgeStore["update"]>[1] = {
        ...(typeof b.name === "string" ? { name: b.name } : {}),
        ...(allow ? { allow } : {}),
        ...(visibility ? { visibility } : {}),
      };
      return { status: 200, body: view(store.update(bridge.id, change)) };
    }
    if (rest.length === 2 && rest[1] === "check" && method === "POST") {
      const b = obj(body) ?? {};
      const secrets = b.secrets === undefined ? undefined : record(b.secrets);
      if (secrets === null) return bad("secrets must be an object of strings.");
      const config = b.config === undefined ? undefined : record(b.config);
      if (config === null) return bad("config must be an object of strings.");
      return { status: 200, body: view(await m.check(bridge.id, signal, secrets, config)) };
    }
    if (rest.length === 3 && rest[1] === "links") {
      const chatId = rest[2] ?? "";
      if (method === "DELETE") return { status: 200, body: view(store.unlink(bridge.id, chatId)) };
      if (method === "PUT") {
        const b = obj(body);
        if (!b || typeof b.botId !== "string") return bad("botId must be a string.");
        if (!who.seesBot(b.botId)) return bad("There's no such bot.");
        if (b.threadId !== undefined && typeof b.threadId !== "string") return bad("threadId must be a string.");
        if (b.chatName !== undefined && typeof b.chatName !== "string") return bad("chatName must be a string.");
        const linked = store.link(bridge.id, {
          chatId,
          botId: b.botId,
          ...(typeof b.threadId === "string" ? { threadId: b.threadId } : {}),
          ...(typeof b.chatName === "string" ? { chatName: b.chatName } : {}),
        });
        return { status: 200, body: view(linked) };
      }
    }
    return { status: 404, body: { error: "Not found" } };
  } catch (err) {
    if (err instanceof BridgeStoreError) return bad(err.message);
    if (signal.aborted) return { status: 499, body: { error: "The request was closed." } };
    if (err instanceof BridgeAuthError) return { status: 502, body: { error: err.message, reason: "auth" } };
    if (err instanceof BridgeError) return { status: 502, body: { error: err.message } };
    throw err;
  }
}

/** A new bridge's shape from a request body, or what's wrong with it; the values are checked when it's added. */
export function readNewBridge(body: unknown): NewBridge | string {
  const b = obj(body);
  if (!b) return "Send the bridge as a JSON object.";
  if (typeof b.kind !== "string" || !(BRIDGE_KINDS as readonly string[]).includes(b.kind))
    return `kind must be one of ${BRIDGE_KINDS.join(", ")}.`;
  if (typeof b.name !== "string") return "name must be a string.";
  const secrets = record(b.secrets);
  if (!secrets) return "secrets must be an object of strings.";
  const config = b.config === undefined ? undefined : record(b.config);
  if (config === null) return "config must be an object of strings.";
  const allow = b.allow === undefined ? [] : strings(b.allow);
  if (allow === null) return "allow must be a list of user ids.";
  return { kind: b.kind as BridgeKind, name: b.name, secrets, ...(config ? { config } : {}), allow };
}

const bad = (error: string): RouteAnswer => ({ status: 400, body: { error } });
const forbidden = (): RouteAnswer => ({ status: 403, body: { error: "Only the bridge's owner can change that." } });

function obj(v: unknown): Record<string, unknown> | undefined {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

function strings(v: unknown): string[] | null {
  return Array.isArray(v) && v.every((x) => typeof x === "string") ? v : null;
}

function record(v: unknown): Record<string, string> | null {
  const o = obj(v);
  if (!o || !Object.values(o).every((x) => typeof x === "string")) return null;
  return o as Record<string, string>;
}
