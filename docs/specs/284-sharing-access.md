# #284 Teams: ownership, sharing and one access check

Issue: #284 · Milestone: Phase 9 · Requirements: FR-TEAM-2 (P-TEAM-2) · Design: TRD §8 (9-5) · Builds on #283

## Goal

Bots, bot computers, routines, library items and group chats belong to someone and are private or shared with
the team. One check decides every route and every event stream.

## Scope

- In: `ownership` table, `TeamAccess` in `server/src/auth/access.ts`, the checks in `http.ts` (routes and SSE),
  sharing routes, share and public links, gateway-wide settings for owners and admins.
- Out: per-person memory, vault, connectors and mailboxes, approvals to the run's starter, authors (#285; until
  then members get 403 on `/memory`, `/vault`, `/connectors`); the share switch and badges in the UI (#286).

## Design

- `gateway.db` migration 4: `ownership(kind, id, owner_id, visibility)`. Kinds: `bot`, `computer` (id = bot id),
  `routine`, `library` (id = `botId/itemId`), `room`.
- Migration of existing data: a thing with no row belongs to the team's owner and is private. That is exactly
  "existing data migrates to the owner, private", with no per-store rewrite, and it holds for data written by
  older gateways later too. Defaults inside a bot: its computer and routines are private to the bot's owner;
  its library items follow the bot's visibility.
- `access.ts`: pure `canSee` (owner, or anyone when shared), `canEdit` (owner, or the team's owner and admins
  when shared), `canAdmin` (owner only: share, unshare, delete). `TeamAccess(person, lookup)` resolves a thing's
  sharing and answers `bot`, `computer`, `routine`, `libraryItem`, `room` at a level (`see | edit | admin`).
  Parts of a bot also need the bot: unsharing a bot hides its computer, routines and library.
- Private means private: the team's owner doesn't see a member's private bot. Local mode (no accounts, the launch
  token, devices paired before accounts) is `Person.local` and sees everything, as today.
- `http.ts` makes one `TeamAccess` per request after authentication, and:
  - lists (`/bots`, `/rooms`, `/routines`, library, `/search`, `/usage`) are filtered;
  - `/bots/:id/*` answers 404 for a bot the person can't see (no existence leak); changing settings needs `edit`,
    deleting and sharing need `admin`; chatting, cards and approvals need `see` (refined in #285);
  - computer routes (`computer`, `screen`, `sandbox`) need the computer to be visible; control needs `edit`,
    moving the sandbox needs `admin`;
  - group chats: list and open need `see` on the room; a room can only hold bots the person sees;
  - streams check on every write: `/bots/:id/events` and `/rooms/:id/events` end (also on the heartbeat) when
    access goes; `/activity` and `/tasks/events` drop bots the person can't see;
  - gateway-wide settings (model roles, computer settings, providers, sandboxes, push, integrations, skills,
    voice settings) change only for owners and admins; `/local` (the desktop's own computer) is the owner's.
- New bots, routines and group chats are their maker's, private. Removing a person passes what they owned to the
  team's owner.
- Share links (`/library/:bot/:item`) need `see`. Public links (#274) work only while their maker can still see
  the item; a removed person's links stop.

## Interfaces

- Types: `Visibility`, `VISIBILITIES`, `OwnedKind`, `Sharing {ownerId, visibility}`.
- `GET /bots` items gain `sharing` and `computerSharing`; rooms, routines and library items gain `sharing`.
- `PUT /bots/:id/sharing`, `PUT /bots/:id/computer/sharing`, `PUT /bots/:id/routines/:rid/sharing`,
  `PUT /bots/:id/library/:item/sharing`, `PUT /rooms/:id/sharing`, body `{visibility}` → `Sharing`.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| ownerId + visibility; existing data migrates to owner, private | `access rules: unstored things belong to the team's owner, private…`, and the first http test (Nova predates teams) |
| One access check used by every route and SSE stream | `TeamAccess` in `access.ts`, used by every route in `http.ts`; the tests below go through the HTTP API |
| A member can't read, list, stream or act on another person's private bot by any route | `sharing http: a member can't read, list, stream or act on another person's private bot by any route` (34 routes, lists, search, usage, activity and task streams) |
| Share links and public links respect visibility | `sharing http: share and public links work only while their maker can see the item` |

Also: `access rules: see, edit and admin…`, `sharing http: a shared bot can be used by the team…` (including an
open stream ending when a bot is unshared), `sharing http: members can't change gateway settings…`.

## Risks and open questions

- Pins and hidden flags are on the bot, so they need `edit`; per-person pins can come later.
- A routine always runs as its bot; whose memory and secrets it uses is #285.
