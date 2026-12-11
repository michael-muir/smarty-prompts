# #353 Matrix bridge (client-server API, /sync)

Issue: #353 · Milestone: Phase 11 · More chat apps · Requirements: FR-MSG2-4, FR-MSG2-6 · Design:
[TRD §10](../TRD.md#10-phase-11-design) (11-3), on the core contracts of [#351](351-bridge-core-apps.md)

## Goal

Bots can be reached from Matrix rooms on any homeserver, with nothing exposed to the internet: the gateway long
polls `/sync` with a bot account's access token.

## Scope

- In: `server/src/bridges/matrix.ts` (adapter + factory), its registration in `server/src/main.ts`, a fake
  homeserver in `server/test/fakes/matrix.ts`, `server/test/bridge-matrix.test.ts`.
- Out: end-to-end encryption (TRD §10: needs Olm/Megolm, a key store and verification UX); the add-dialog fields
  (#357, from `fields`); the guide (#358). No core change and no new dependency.

## Design

### Settings and check

`fields`: `homeserver` (plain, required, "https://matrix.example.org") and `accessToken` (secret, required).
`check` calls `GET /_matrix/client/v3/account/whoami`; the account is the `user_id` (`@smarty:example.org`). A
homeserver that isn't an `http(s)` URL is refused before any call. The token only ever goes in the
`Authorization` header.

### Receiving

One loop: `GET /_matrix/client/v3/sync?filter=<inline JSON>&timeout=30000&since=<next_batch>`. The filter drops
presence and account data and keeps room events of types `m.room.message`, `m.reaction`, `m.room.redaction`,
`m.room.member`, `m.room.name`, `m.room.encryption`, `m.room.encrypted`. The first call of a connection uses
`timeout=0` so the bridge shows as connected at once ("ready").

- **No replays.** `next_batch` is saved with `host.state` after each batch's events were handed to the core. With
  no saved token (a new bridge) the first sync only takes the position, room names and encryption state and the
  pending invites; old history isn't answered.
- **Mapping.** `m.room.message` → `message` (body text; reply fallbacks `> …` stripped; `m.image`, `m.file`,
  `m.audio`, `m.video` → `files` with the `mxc://` URI as id). A message with an `m.replace` relation → `edit`
  (text from `m.new_content`). `m.room.redaction` → `delete`. The bot's own events are skipped. Chat ID is the
  room ID; user ID is the Matrix ID (`@ann:example.org`), as allow lists use (FR-MSG2-6).
- **Invites.** An invite (`rooms.invite`) is joined only when the inviter is on the bridge's allow list (as it was
  when the connection opened). Others are left pending, untouched.
- **Encrypted rooms.** A room is encrypted when its state has `m.room.encryption`, or an `m.room.encrypted` event
  appears. On an invite to one from an allowed person, or when a joined room turns encrypted, the adapter sends one
  plain notice ("This room is end-to-end encrypted, which I can't read yet…") and leaves. The room is remembered
  (in `host.state`, last 500). If it isn't linked, a `message` with empty text from that person is handed to the
  core so the room shows in recent chats; `chatInfo` answers `encrypted: true` for it, so it's marked
  "encrypted, not supported". `send` to a remembered encrypted room throws a `BridgeError` and posts nothing.

### Sending

- `PUT /_matrix/client/v3/rooms/{room}/send/m.room.message/{txnId}` with `body` (the Markdown) plus
  `format: org.matrix.custom.html` and `formatted_body` (`toTelegramHtml`, whose tags Matrix's HTML subset covers).
- **Idempotent transaction IDs.** A txn ID is `sp<random>.<n>`, and the adapter remembers the one used for a call
  that failed, keyed by room and content; the same call again (the core retrying after a 429) reuses it, so the
  homeserver answers with the first event instead of posting twice.
- **Streaming edits**: `m.replace` relation, `body` `* text`, `m.new_content` with the full text.
  `limits.editIntervalMs` is 1,500, so the core edits at most once per 1.5 s.
- **Files out**: `POST /_matrix/media/v3/upload?filename=…`, then an `m.image` or `m.file` message with the
  `content_uri`. **Files in**: `GET /_matrix/client/v1/media/download/{server}/{id}` (authenticated media),
  falling back to `/_matrix/media/v3/download/…` when the homeserver doesn't know the first (404/400
  `M_UNRECOGNIZED`).
- Limits: 16,000 characters, 20 MB files, `canEdit: true`, `buttons: 0` (Matrix has no buttons).

### Approvals

`buttons: 0`, so cards go out with their `Reply approve N or deny N.` line and text answers work as everywhere.
The adapter also remembers which posted event carries which approval number (parsed from that line; last 200, in
`host.state` so a restart keeps them). A ✅ or ❌ reaction (`m.annotation`, variation selector ignored) on such
an event becomes a `message` with text `approve N` / `deny N` from the reacting person, so the core applies the
same allow list, FR-TEAM-3 checks and "already answered" replies as for typed answers.

### Errors

`429 M_LIMIT_EXCEEDED` → `RetryAfterError(retry_after_ms)` (or the `Retry-After` header, else 1 s); the core
waits and retries sends, and reconnects the sync after that delay. `M_UNKNOWN_TOKEN` / `M_MISSING_TOKEN` (401) →
`BridgeAuthError`, which stops the bridge. Anything else is a `BridgeError` naming the call and `errcode`, never
the token.

## Interfaces

```ts
// server/src/bridges/matrix.ts
export const MATRIX_LIMITS: BridgeLimits; // 16_000 chars, 1_500 ms, canEdit, 20 MB, buttons: 0
export const SYNC_TIMEOUT_MS = 30_000;
export interface MatrixOptions { fetch?: typeof fetch; syncTimeoutMs?: number }
export class MatrixAdapter implements BridgeAdapter { connect; send; edit; download; chatInfo }
export function matrixInbound(roomId: string, event: Json, self: string): BridgeInput[];
export function matrixFactory(opts?: MatrixOptions): AdapterFactory; // kind "matrix", fields as above
```

State kept with `host.state`: `{ nextBatch?: string; cards?: [eventId, n][]; encrypted?: string[] }`.

## Test plan

| Acceptance criterion | Shown by (`bridge-matrix.test.ts`) |
| --- | --- |
| Homeserver URL + access token; check via `/account/whoami` | "check: whoami names the account; a refused token is an auth error; a bad homeserver is refused" |
| `/sync` long poll (30 s, filter), `next_batch` persisted, restarts resume without replays | "sync: ready at once, then 30 s polls with the filter; messages, edits, deletes and files map"; "next_batch is saved after each batch: a new adapter resumes without replays, and a new bridge skips old history" |
| Joins only on invites from allowed people | "invites: joined only from allowed people" |
| `PUT …/send/…/{txnId}`, idempotent; `m.replace` edits ≤ once per 1.5 s | "send: HTML and body; a retried send reuses its txn id and posts once"; "edits are m.replace relations; limits say 1.5 s" |
| Approvals: text and ✅ / ❌ reactions | "a ✅ / ❌ reaction on a card becomes approve N / deny N; others are ignored"; "through the manager: a reaction from an allowed person answers the card, a stranger's is dropped" |
| Media in (v1, v3 fallback), out via v3 upload | "files: downloads use authenticated media, falling back to v3; uploads go to v3" |
| Encrypted rooms not linked, shown as unsupported, one plain reply then leave | "encrypted rooms: an invite gets one plain reply and a leave, shows in recent chats as encrypted; sends there are refused" |
| 429 `retry_after_ms`; `M_UNKNOWN_TOKEN` stops | "errors: 429 is RetryAfterError with retry_after_ms; M_UNKNOWN_TOKEN is an auth error that stops the bridge" |
| Fake homeserver, offline | `server/test/fakes/matrix.ts`; every test above |

Other: abort stops a waiting sync promptly; chatInfo reads `m.room.name` and `m.room.encryption`.

## Risks and open questions

- The allow list for invites is the one the connection opened with; a person added later is joined after the next
  reconnect (or invites the bot again). Their messages in already-joined rooms work at once (the core checks).
- Reaction approvals are found by the card's `approve N` text; if that wording changes, reactions stop working
  (text answers don't). The test pins it against `cardMessage`.
- No E2EE: most private Matrix chats are encrypted by default, so people must create unencrypted rooms for bots.
  The guide (#358) says so.
