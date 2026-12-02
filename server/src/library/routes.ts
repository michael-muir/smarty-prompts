// The Library's HTTP routes (#258): list, pin, remove and share a bot's items, and serve one in a sandbox.
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { LibraryItem } from "../types.ts";
import type { LibraryStore } from "./store.ts";

/**
 * What every served item gets. `sandbox allow-scripts` gives it an opaque origin even when opened directly (a share
 * link), so it can't read the gateway's cookies or call its API; `default-src 'none'` stops all network use.
 */
export const PAGE_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "media-src data: blob:",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'self'",
  "sandbox allow-scripts",
].join("; ");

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
): Promise<LibraryResponse | undefined> {
  if (rest.length === 0 && method === "GET") return { status: 200, body: store.list(botId) };
  const id = rest[0];
  const item: LibraryItem | undefined = id ? store.get(botId, id) : undefined;
  if (!id || !item) return { status: 404, body: { error: "There's no such item in this Library." } };
  if (rest.length === 1 && method === "PATCH") {
    const body = await readJson();
    if (typeof body.pinned !== "boolean") return { status: 400, body: { error: "pinned must be true or false" } };
    return { status: 200, body: store.setPinned(botId, id, body.pinned) };
  }
  if (rest.length === 1 && method === "DELETE") {
    store.remove(botId, id);
    return { status: 204, body: undefined };
  }
  if (rest.length === 2 && rest[1] === "share" && method === "GET") {
    return { status: 200, body: { url: shareUrl(publicUrl, botId, id) } };
  }
  if (rest.length === 2 && rest[1] === "view" && method === "POST" && views) {
    return { status: 200, body: { path: `${shareUrl(undefined, botId, id)}?view=${views.issue(botId, id)}` } };
  }
  return undefined;
}

/** `GET /library/:botId/:itemId`: the item's content, sandboxed. */
export function servedItem(store: LibraryStore, botId: string, id: string, framedByApp = false): LibraryResponse {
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
      "content-security-policy": framedByApp
        ? PAGE_CSP.replace("frame-ancestors 'self'", `frame-ancestors ${APP_FRAME_ANCESTORS}`)
        : PAGE_CSP,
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
