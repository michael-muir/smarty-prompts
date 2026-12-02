// The Library's HTTP routes (#258): list, pin, remove and share a bot's items, and serve one in a sandbox.
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { LibraryItem } from "../types.ts";
import type { LibraryStore } from "./store.ts";

/**
 * What every served item gets. `sandbox allow-scripts` gives it an opaque origin even when opened directly (a share
 * link), so it can't read the gateway's cookies or call its API; `default-src 'none'` stops all network use.
 */
export function pageCsp(network = false, frameAncestors = "'self'"): string {
  return [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    // An item the person let use the internet (#274) may fetch and load images and media over HTTPS; it stays in
    // the sandbox, so it still has no origin, no forms, no popups and no way to move the top page.
    ...(network ? ["connect-src https:"] : []),
    network ? "img-src data: blob: https:" : "img-src data: blob:",
    "font-src data:",
    network ? "media-src data: blob: https:" : "media-src data: blob:",
    "form-action 'none'",
    "base-uri 'none'",
    `frame-ancestors ${frameAncestors}`,
    "sandbox allow-scripts",
  ].join("; ");
}

/** The CSP of an item without network access. */
export const PAGE_CSP = pageCsp();

/** Requests a minute one address may make to public links: plenty to open and reload, too few to guess. */
export const PUBLIC_RATE = 60;

/** A fixed one-minute window per address, for public links (#274). */
export class PublicRateLimit {
  private readonly windows = new Map<string, { start: number; count: number }>();
  private readonly now: () => number;
  private readonly max: number;
  constructor(now: () => number = Date.now, max = PUBLIC_RATE) {
    this.now = now;
    this.max = max;
  }

  /** Counts one request; the seconds to wait when it is over the limit, else 0. */
  take(address: string): number {
    const now = this.now();
    for (const [a, w] of this.windows) if (now - w.start >= 60_000) this.windows.delete(a);
    const w = this.windows.get(address) ?? { start: now, count: 0 };
    w.count++;
    this.windows.set(address, w);
    return w.count > this.max ? Math.ceil((w.start + 60_000 - now) / 1000) : 0;
  }
}

/** A view link's lifetime: long enough to open and reload the page, short enough that a copied one goes stale. */
export const VIEW_TTL_MS = 10 * 60_000;

/**
 * View links (#263): the app's frame can't send the gateway's token, so it loads the item from a URL that carries a
 * short-lived capability for that one item. Kept in memory: a restart ends them all.
 */
export class ViewTokens {
  private readonly tokens = new Map<string, { botId: string; itemId: string; expires: number }>();
  private readonly now: () => number;
  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  issue(botId: string, itemId: string): string {
    const now = this.now();
    for (const [t, v] of this.tokens) if (v.expires <= now) this.tokens.delete(t);
    const token = randomBytes(24).toString("base64url");
    this.tokens.set(token, { botId, itemId, expires: now + VIEW_TTL_MS });
    return token;
  }

  /** Whether `token` opens this item now. */
  allows(token: string, botId: string, itemId: string): boolean {
    for (const [t, v] of this.tokens) {
      const a = Buffer.from(t);
      const b = Buffer.from(token);
      if (a.length === b.length && timingSafeEqual(a, b)) {
        return v.botId === botId && v.itemId === itemId && v.expires > this.now();
      }
    }
    return false;
  }
}

/**
 * Who may frame a view link: the web app (this origin), the desktop (a file page; `*` doesn't match file:), its dev
 * server, and the phone app's own origins.
 */
export const APP_FRAME_ANCESTORS = "'self' file: http://localhost:* capacitor://localhost https://localhost";

export type LibraryResponse =
  | { status: number; body: unknown }
  | { status: 200; page: string; headers: Record<string, string> };

/** `rest` is what follows /bots/:id/library. */
export async function botLibraryRoute(
  store: LibraryStore,
  botId: string,
  method: string,
  rest: string[],
  readJson: () => Promise<Record<string, unknown>>,
  publicUrl: string | undefined,
  views?: ViewTokens,
  by = "this computer",
): Promise<LibraryResponse | undefined> {
  if (rest.length === 0 && method === "GET") return { status: 200, body: store.list(botId) };
  const id = rest[0];
  const item: LibraryItem | undefined = id ? store.get(botId, id) : undefined;
  if (!id || !item) return { status: 404, body: { error: "There's no such item in this Library." } };
  if (rest.length === 1 && method === "PATCH") {
    const body = await readJson();
    const { pinned, network } = body;
    if (typeof pinned !== "boolean" && typeof network !== "boolean") {
      return { status: 400, body: { error: "pinned or network must be true or false" } };
    }
    if (
      (pinned !== undefined && typeof pinned !== "boolean") ||
      (network !== undefined && typeof network !== "boolean")
    ) {
      return { status: 400, body: { error: "pinned and network must be true or false" } };
    }
    if (typeof pinned === "boolean") store.setPinned(botId, id, pinned);
    if (typeof network === "boolean") store.setNetwork(botId, id, network, by);
    return { status: 200, body: store.get(botId, id) };
  }
  if (rest.length === 2 && rest[1] === "public" && method === "POST") {
    const made = store.makePublic(botId, id, by);
    if (!made) return { status: 404, body: { error: "There's no such item in this Library." } };
    return {
      status: 200,
      body: { url: publicLinkUrl(publicUrl, made.token), reachable: !!publicUrl, item: made.item },
    };
  }
  if (rest.length === 2 && rest[1] === "public" && method === "DELETE") {
    return { status: 200, body: store.revokePublic(botId, id) };
  }
  if (rest.length === 1 && method === "DELETE") {
    store.remove(botId, id);
    return { status: 204, body: undefined };
  }
  if (rest.length === 2 && rest[1] === "share" && method === "GET") {
    return { status: 200, body: { url: shareUrl(publicUrl, botId, id), reachable: !!publicUrl } };
  }
  if (rest.length === 2 && rest[1] === "view" && method === "POST" && views) {
    return { status: 200, body: { path: `${shareUrl(undefined, botId, id)}?view=${views.issue(botId, id)}` } };
  }
  return undefined;
}

/** `GET /library/:botId/:itemId`: the item's content, sandboxed. */
export function servedItem(store: LibraryStore, botId: string, id: string, framedByApp = false): LibraryResponse {
  // The network setting is read on every load, so turning it off applies to the next one.
  const item = store.get(botId, id);
  const content = item ? store.content(botId, id) : undefined;
  if (!item || content === undefined) return { status: 404, body: { error: "There's no such item in this Library." } };
  const html = item.kind === "page" || item.kind === "app";
  return {
    status: 200,
    page: content,
    headers: {
      "content-type": html ? "text/html; charset=utf-8" : "text/plain; charset=utf-8",
      // A view link is for the app's frame, which isn't on the gateway's origin (the desktop's is a file).
      "content-security-policy": pageCsp(!!item.network, framedByApp ? APP_FRAME_ANCESTORS : "'self'"),
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "cache-control": "no-store",
    },
  };
}

/** The link that opens an item for anyone signed in on this gateway. */
export function shareUrl(publicUrl: string | undefined, botId: string, id: string): string {
  const path = `/api/v1/library/${encodeURIComponent(botId)}/${encodeURIComponent(id)}`;
  return publicUrl ? new URL(path, publicUrl).toString() : path;
}

/** A public link (#274): anyone with it opens the one item, read-only, without signing in. */
export function publicLinkUrl(publicUrl: string | undefined, token: string): string {
  const path = `/api/v1/public/library/${token}`;
  return publicUrl ? new URL(path, publicUrl).toString() : path;
}
