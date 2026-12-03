# #274 Library: network access for bot-made apps, and public share links

Issue: #274 · Milestone: Phase 8 · Requirements: P-LIB-2, FR-LIB-2, NFR-SEC-4

## Goal

The person can let one Library page or app use the internet, and can give one item a public link that opens it
for anyone, read-only, without signing in. Both are off by default, both are switched by the person only, and both
keep the item in the opaque-origin sandbox.

## Scope

- In: a per-item network switch and a per-item public link in the store, the routes and the page viewer; the CSP
  per setting; the public route with its rate limit; revocation; the docs (#258, #263 specs, SRD FR-LIB-2).
- Out: a bot tool for either switch (never: only the person turns them on). Making the gateway reachable from
  outside (that is the server setup of #161 and its public URL). Expiring public links (they last until turned
  off). Showing a public link again later (it is stored hashed; turning it off and on makes a new one).

## Design

### Store (`server/src/library/store.ts`)

`LibraryItem` gains two optional records, kept in the bot's `index.json`:

- `network?: {by, at}`: set while the item may use the internet; who turned it on and when.
- `publicLink?: {by, at}`: set while the item has a public link; who made it and when.

`by` names who did it: the signed-in account's id, the paired device's id, or `this computer` for the app that
launched the gateway.

The token itself is never stored. `makePublic` draws 32 random bytes (256 bits), returns them once as base64url,
and keeps only `sha256(token)` (hex) in `<dataDir>/library/public.json` (`{[hash]: {botId, itemId}}`). A lookup
hashes the presented token and reads the map; nothing else is accepted. Making a new link replaces the old hash;
`revokePublic`, removing the item and removing the bot delete the hash, so the old URL stops working at once.

`save` keeps `pinned` when the bot saves the same path again. The person allowed one version: when the bot saves
different content, both switches turn off, the public link's hash is deleted (the old URL answers 404), and the item
gets `sharingReset: {reason: "changed", at}`. The Sharing panel then says "Changed since you allowed it" until the
person turns a switch on again, which clears it. A re-save with identical content keeps both switches.

### CSP (`server/src/library/routes.ts`)

`pageCsp({network, frameAncestors})`. With the network off it is exactly today's `PAGE_CSP`. With it on, only these
change:

```
connect-src https:; img-src data: blob: https:; media-src data: blob: https:
```

Everything else stays: `default-src 'none'`, `form-action 'none'`, `base-uri 'none'` and `sandbox allow-scripts`
(no same-origin, no top navigation, no popups, no forms). The setting is read on every request, so turning it off
applies to the next load; the open viewer reloads its frame when the switch changes.

### Routes

| Route | Answer |
| --- | --- |
| `PATCH /bots/:id/library/:item` `{pinned?, network?}` | the item; 400 unless one of them is a boolean |
| `GET /bots/:id/library/:item/share` | `{url, reachable}`; `reachable` is whether the gateway has a public URL |
| `POST /bots/:id/library/:item/public` | `{url, reachable, item}`: a new public link, shown once |
| `DELETE /bots/:id/library/:item/public` | the item, without its public link |
| `GET /public/library/:token` | the item, sandboxed; no session needed |

These are person routes behind the gateway's access rules (#160); the bot's tools have no way to call them.

`GET /api/v1/public/library/:token` is handled before authentication, like the view link. It serves only the one
item the token names, with `servedItem`'s headers (the item's network setting included) and
`frame-ancestors 'self'`. It never lists, never reads anything else, and answers 404 for an unknown or revoked
token. A per-address limit (60 requests a minute; `429` with `retry-after`) stops guessing and hammering. The
Host check (#160) still applies: a public link only works when the gateway is reachable at its public URL.

### UI (`packages/ui/src/library/PageViewer.tsx`)

A **Sharing** button in the viewer's top bar (next to Copy link) opens a small panel under it with:

- **Allow this app to use the internet** (pages and apps only), a switch. Off by default.
- **Public link**, a switch. Turning it on shows the new link with a Copy button and "Copy it now: it's shown
  once." Turning it off revokes it. When the gateway has no public URL, a note says "Only people who can reach this
  gateway can open it. It's on this computer only right now."

`libraryOptions(item, reachable)` in `panel-state.ts` gives the switch states and notes as a pure function.

## Interfaces

```ts
// types.ts
export interface LibraryGrant { by: string; at: number }
LibraryItem.network?: LibraryGrant
LibraryItem.publicLink?: LibraryGrant
// contracts gateway calls
setLibraryNetwork: { args: [botId, itemId, on: boolean]; result: LibraryItem }
makeLibraryPublic: { args: [botId, itemId]; result: { url: string; reachable: boolean; item: LibraryItem } }
revokeLibraryPublic: { args: [botId, itemId]; result: LibraryItem }
shareLibraryItem: result { url: string; reachable?: boolean }
```

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Network switch per item, off by default, person only | `library.test.ts` › network switch: CSP per setting, who and when, off at once; `library_save` keeps it and has no network input |
| Stays in the opaque-origin sandbox | same test: `sandbox allow-scripts`, no `allow-same-origin`, `form-action 'none'` |
| Public link: 256-bit token, stored hashed | `library.test.ts` › public link: token length, only the sha256 on disk |
| Serves only that item, read-only | public link test: other items, other paths and methods refused; 404 for an unknown token |
| Revocable at once | public link test: DELETE, item removal and bot removal end it |
| New content needs approval again | `library.test.ts` › new content turns both switches off; identical keeps them |
| Rate-limited | `library.test.ts` › public link rate limit |
| Loopback warning, switch states | `panel-tabs.test.ts` › library options; review scene `page-viewer-sharing` |

## Risks and open questions

- A page with the network on can read its own URL; on a public link that URL is the link itself, which is already
  public. `referrer-policy: no-referrer` keeps it out of outgoing requests' headers.
- Resolved (owner, 2026-12-02): a bot changing an allowed item no longer keeps the grants; new content turns both
  switches off and the person re-approves that version.
