// The Library's HTTP routes (#258): list, pin, remove and share a bot's items, and serve one in a sandbox.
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
  return undefined;
}

/** `GET /library/:botId/:itemId`: the item's content, sandboxed. */
export function servedItem(store: LibraryStore, botId: string, id: string): LibraryResponse {
  const item = store.get(botId, id);
  const content = item ? store.content(botId, id) : undefined;
  if (!item || content === undefined) return { status: 404, body: { error: "There's no such item in this Library." } };
  const html = item.kind === "page" || item.kind === "app";
  return {
    status: 200,
    page: content,
    headers: {
      "content-type": html ? "text/html; charset=utf-8" : "text/plain; charset=utf-8",
      "content-security-policy": PAGE_CSP,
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
