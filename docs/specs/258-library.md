# #258 Library store, pages and share links

Issue: #258 · Milestone: Phase 8 · Requirements: P-LIB-1, P-LIB-2, FR-LIB-1, FR-LIB-2, NFR-SEC-4

## Goal

Each bot keeps a Library of the pages, documents, files and small apps it makes. The bot saves and lists them with
tools; the person lists, pins, opens and shares them; pages are served so they can't reach the app or the network.

## Scope

- In: the library store, the `library_save` and `library_list` tools, the HTTP routes to list, pin, remove, open
  and share an item, the sandboxed page response, removal with the bot.
- Out: the Library tab and page viewer (#263). Public links (off by default; there is no switch to turn them on
  yet, so every link needs a signed-in session). Network access for approved apps (every page and app gets
  `connect-src 'none'` until the owner decides how an app is approved). Binary files (content is text).
  The tools for agent CLIs (Claude, Codex, Cursor): they come with the gateway tool runner (loop and Pi) first.

## Design

`server/src/library/store.ts`, `LibraryStore(dataDir)`:

- `<dataDir>/library/<botId>/index.json` holds the items; `<dataDir>/library/<botId>/files/<itemId>` holds a copy
  of each item's content as last saved. The item's `path` names the file in the bot's workspace, which
  `library_save` writes too. Serving the copy means a page opens while the bot's computer sleeps or is in the cloud.
- An item is saved again by id, or by the same workspace path: the id, `pinned` and the share link stay.
- Writes are atomic (temp file + rename). Content is capped at 2 MB; a title at 120 characters.

Tools (`server/src/tools/library.ts`), offered when the run has `library` access (the gateway gives it to every
run):

- `library_save {kind, title, path, content}`: writes the file in the workspace (as `write_file` does, so it asks
  like `write_file`: approval `ask`) and saves the item. Returns the item id.
- `library_list {}`: the bot's items, approval `none`.

Pages and apps are served from `GET /api/v1/library/<botId>/<itemId>` with:

```
content-type: text/html; charset=utf-8   (page, app)  /  text/plain; charset=utf-8 (doc, file)
content-security-policy: default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline';
  img-src data: blob:; font-src data:; media-src data: blob:; form-action 'none'; base-uri 'none';
  frame-ancestors 'self'; sandbox allow-scripts
x-content-type-options: nosniff; referrer-policy: no-referrer; cache-control: no-store
```

The CSP `sandbox` directive gives the page an opaque origin even when it is opened directly (a share link), so it
can't read the gateway's cookies or call its API; `default-src 'none'` stops all network use. The app shows the
page in an `<iframe sandbox="allow-scripts">` without `allow-same-origin` (#263).

The route is behind the gateway's normal access rules (#160): the launch token, a device token, or a signed-in
cookie session. That is what a share link is: `GET /bots/:id/library/:item/share` returns
`{url}` (the gateway's public URL when set, else a path), which opens for anyone signed in on the same gateway.

## Interfaces

`types.ts`:

```ts
export const LIBRARY_KINDS = ["page", "doc", "file", "app"] as const;
export type LibraryKind = (typeof LIBRARY_KINDS)[number];
export interface LibraryItem { id: string; kind: LibraryKind; title: string; path: string; pinned: boolean; updatedAt: number }
export interface LibraryAccess { save(input: NewLibraryItem): LibraryItem; list(): LibraryItem[] }
RunRequest.library?: LibraryAccess
```

HTTP (under `/api/v1`):

| Route | Answer |
| --- | --- |
| `GET /bots/:id/library` | `LibraryItem[]`, pinned first, then newest |
| `PATCH /bots/:id/library/:item` `{pinned}` | the item; 400 without a boolean |
| `DELETE /bots/:id/library/:item` | 204 (the workspace file stays) |
| `GET /bots/:id/library/:item/share` | `{url}` |
| `GET /library/:botId/:item` | the content, with the headers above |

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Per-bot library backed by workspace files | `library.test.ts` › saves to the workspace and the store; re-save keeps id and pin |
| `library_save` and `library_list` tools | `library.test.ts` › tools save and list; `library_save` asks |
| Pins | `library.test.ts` › PATCH pins; list puts pinned first |
| Pages served sandboxed with strict CSP | `library.test.ts` › page route sends the CSP with `sandbox allow-scripts` and `default-src 'none'` |
| Share links for signed-in people only | `library.test.ts` › share link refused without a session, opens with a cookie session |
| Public links off by default | same test: no route serves an item without access |

Other tests: unknown bot or item is 404; a bad kind or empty title is refused; deleting a bot removes its library.

## Risks and open questions

- Owner decision: how an app is approved for network access, and whether public links get a switch.
