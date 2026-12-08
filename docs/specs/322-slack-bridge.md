# #322 Slack bridge (Socket Mode)

Issue: #322 · Milestone: Phase 10 · Requirements: FR-MSG-2 (and the Slack parts of FR-MSG-4, FR-MSG-6, FR-MSG-9)
· Design: [TRD §9](../TRD.md) (10-5) · Builds on: [#318 bridge core](318-bridge-core.md)

## Goal

Talk to a bot from Slack with no public URL: the gateway holds a Socket Mode websocket for events and uses the
Web API for replies, edits, buttons and files.

## Scope

- In: `server/src/bridges/slack.ts` (`SlackAdapter`, `slackFactory`, pure `slackInbound`, `slackBlocks`,
  `escapeSlack`); one line registering `slackFactory()` in `main.ts`; a fake Slack (`server/test/fakes/slack.ts`:
  Web API over HTTP and a minimal websocket server written on `node:http` upgrade); `server/test/bridge-slack.test.ts`.
- Out, and where it goes:
  - Markdown → mrkdwn conversion and splitting at 40,000 characters: #320's `toMarkup`. Until then the adapter
    sends the text as is, escaping only `&`, `<` and `>` (Slack's control characters), so nothing a model writes
    can become a mention or a link by accident.
  - Rendering approval cards into buttons and handling presses: #321. This adapter already posts
    `OutMessage.buttons` as Block Kit and turns presses into `button` events.
  - Downloading inbound files into the bot's inbox: #320. Inbound `files` carry Slack's id, name, size and type.
  - Ephemeral refusals for people not allowed (FR-MSG-6): #321.
  - Setup steps (scopes, Socket Mode switch, user ids): #327.

## Design

- **Secrets**: `botToken` (`xoxb-`, Web API) and `appToken` (`xapp-`, Socket Mode). `check` calls `auth.test`
  with the bot token (account `@user (team)`) and `apps.connections.open` with the app token, which also proves
  Socket Mode is on.
- **connect**: `apps.connections.open` → a `wss://` address → Node's built-in `WebSocket`. Every frame with an
  `envelope_id` is acknowledged at once, before it is mapped: Slack resends an unacknowledged envelope, which is
  how it resumes after a drop, and the core's dedupe drops the repeat. `hello` → `ready`. `disconnect` (refresh,
  too many connections) resolves `connect` so the core opens a fresh socket; a socket error rejects with a
  `BridgeError`; a close resolves. Abort closes the socket and resolves at once, also while the address is being
  fetched.
- **Inbound** (`slackInbound`, pure): `events_api` `message` events with no subtype, `file_share` or
  `thread_broadcast` → `message` (`id` = `ts`, `replyThread` = `thread_ts`, files); `message_changed` → `edit`
  (`id` = `<ts>@<edited.ts>`, skipped when only an unfurl changed the message); `message_deleted` → `delete`.
  Anything from a bot (`bot_id`) is skipped, so the bridge never answers or re-reads its own streamed edits.
  `interactive` `block_actions` → one `button` per action (`payload` = the button's value). `app_mention` is not
  mapped: the same message arrives as a `message` event.
- **Outbound**: every Web API call is form-encoded (objects as JSON strings, which every method accepts).
  `send` → `chat.postMessage` (`thread_ts` from `replyThread`; Block Kit sections of ≤ 3,000 characters plus
  one `actions` row when there are buttons); `edit` → `chat.update`, with `blocks: []` when the new message has
  no buttons so an answered approval loses them. Files: each is checked against `fileBytes` (20 MB, FR-MSG-4)
  before anything is posted, then uploaded after the text with `files.getUploadURLExternal`, a POST of the bytes,
  and `files.completeUploadExternal` into the same chat and thread.
- **Errors**: HTTP 429 or `ratelimited` → `RetryAfterError(Retry-After seconds)`; `invalid_auth`, `not_authed`,
  `token_revoked`, `token_expired`, `account_inactive`, `missing_scope`, `no_permission`,
  `not_allowed_token_type` → `BridgeAuthError`; any other Slack error → `BridgeError` naming the method and
  Slack's code, never a token.
- **Limits**: 40,000 characters, an edit at most once per second, edits allowed, files up to 20 MB.

## Interfaces

```ts
export function slackFactory(opts?: { apiBase?: string; fetch?: typeof fetch }): AdapterFactory; // kind "slack"
export class SlackAdapter implements BridgeAdapter {}
export function slackInbound(envelopeType: string, payload: Record<string, unknown>): BridgeInput[];
export function slackBlocks(message: OutMessage): Record<string, unknown>[];
export function escapeSlack(text: string): string;
export const SLACK_LIMITS: BridgeLimits;
```

No core interface changes; no new dependencies.

## Test plan

All in `server/test/bridge-slack.test.ts`, offline, against `server/test/fakes/slack.ts`.

| Acceptance criterion (from the issue) | Shown by |
| --- | --- |
| Socket Mode via apps.connections.open and Node's built-in WebSocket; envelopes acknowledged | "Socket Mode: hello is ready, every envelope is acknowledged…", "through the core: …" (a resent envelope reaches the bot once) |
| chat.postMessage, chat.update, file upload; mrkdwn mapping; Block Kit approvals | "send posts escaped text in its thread with Block Kit buttons…", "files are uploaded after the text…"; mrkdwn conversion itself is #320 (escaping tested here) |
| Reconnect on disconnect messages; 429 handling; abort stops it | "a disconnect message ends the connection…", "send and edit map 429 to retry-after…", "a refused app token stops the bridge; a rate limit on the address…", "abort closes the socket promptly…" |
| Fake Slack server tests, offline | this file; `package.json` files unchanged |

Other tests: own and unfurl edits ignored; credentials check; tokens absent from errors and the bridge view.

## Risks and open questions

- Slack's files.uploadV2 in the SDKs is these three calls; Slack may retire the older endpoints, not these.
- A bot token missing a scope (`missing_scope`) stops the bridge as an auth problem so the owner sees it and
  re-checks, rather than retrying forever.
- The fake websocket server is minimal (unfragmented text frames, close); enough for Socket Mode's JSON frames.
