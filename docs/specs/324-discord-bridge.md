# #324 Discord bridge (gateway)

Issue: #324 · Milestone: Phase 10 · Requirements: FR-MSG-2, FR-MSG-9 (and the Discord parts of FR-MSG-4, FR-MSG-6)
· Design: [TRD §9](../TRD.md) (10-7) · Builds on: [#318 bridge core](318-bridge-core.md)

## Goal

A bot answers in Discord: an `AdapterFactory` for `kind: "discord"` that holds the gateway websocket (no
listening port) and posts through REST, following the adapter rules in the #318 spec.

## Scope

- In: `server/src/bridges/discord.ts`, its registration in `main.ts`, a fake Discord (`server/test/fakes/discord.ts`:
  REST plus a hand-rolled gateway websocket) and `server/test/bridge-discord.test.ts`.
- Out, and where it goes:
  - Markdown → Discord markdown and splitting at 2,000 characters: #320's `toMarkup` (the core splits at
    `limits.textLength`). Until then text is sent as written; Discord renders Markdown natively.
  - Downloading inbound attachments into the bot's inbox: #320. The adapter reports them as `files`.
  - Mapping a press to an approval and refusing others: #321. The adapter acknowledges every press.
  - The setup steps (Developer Portal, the Message Content intent, invite scopes, finding user ids): #327.

## Design

- **Secrets**: `botToken`. `check` calls `GET /users/@me`; the account is `@username`.
- **Gateway v10** (`connect`): `GET /gateway/bot` for the URL, then Node's built-in `WebSocket` with
  `?v=10&encoding=json`. On Hello it starts the heartbeat (first beat after `interval × jitter`, then every
  interval, answering op 1 at once) and sends Identify with intents Guilds, Guild Messages, Direct Messages and
  Message Content (`DISCORD_INTENTS`). `READY` and `RESUMED` emit `{kind: "ready"}`.
- **Resume**: the session id, `resume_gateway_url` and last sequence stay on the adapter instance. The next
  `connect` opens the resume URL and sends Resume; Discord replays what was missed and the core's dedupe drops
  repeats. Op 7 (reconnect) ends the connection with a resumable close (4000); op 9 with `d: false` and close
  codes 4007/4009 forget the session, so the next connect identifies. An abort forgets it too.
- **Dead connections**: a beat with no ack since the last one ends the connection (the core reconnects).
- **Close codes**: 4004 → `BridgeAuthError` (stops until checked). 4010–4014 → `BridgeError` in plain words;
  4014 says to turn on the Message Content intent. These retry on the core's backoff (up to 60 s), so turning
  the intent on recovers without a new check. Anything else ends the connection normally.
- **Inbound mapping** (`toInbound`, pure): `MESSAGE_CREATE` → `message` (attachments as `files`, `<@id>`
  mentions as `@Name` so the core's mention routing works), `MESSAGE_UPDATE` with `edited_timestamp` →
  `edit` (id `<messageId>@<editedTime>`; embed unfurls are ignored), `MESSAGE_DELETE` → `delete`. The bot's
  own messages are left out (it isn't a person; this isn't people filtering).
- **Buttons** (`toButton`): a component interaction (type 3) → `button` with `payload = custom_id`, and the
  adapter acknowledges it at once with a deferred update (callback type 6), as Discord needs an answer within
  3 s; the core edits the message afterwards.
- **Outbound**: `POST /channels/:id/messages` and `PATCH …/messages/:id` with `content`, `components` (buttons
  in rows of five, at most 25; primary → 1, danger → 4, others → 2) and `allowed_mentions: {parse: []}` so a
  model's reply never pings @everyone or a role. An edit without buttons removes them. `replyThread` posts in
  that thread (a thread is a channel in Discord) and the returned ref points there.
- **Files**: multipart (`payload_json` + `files[n]`) with Node's `FormData`/`Blob`; a file over
  `limits.fileBytes` (10 MB, Discord's bot limit without boosts) is refused with a `BridgeError` before upload.
- **Rate limits**: 429 → `RetryAfterError` from `retry_after` (seconds) or `Retry-After`. Per-route buckets:
  when an answer says `X-RateLimit-Remaining: 0`, the next call on that route (method + channel) waits
  `X-RateLimit-Reset-After` first (abortable). The core still paces the bridge as a whole.
- **Errors**: 401 → `BridgeAuthError`; 403, 404 and others → `BridgeError` in plain words. No message holds the
  token; the core redacts anyway.
- **Limits**: `{textLength: 2000, editIntervalMs: 1500, canEdit: true, fileBytes: 10 MB}` (FR-MSG-5's 1.5 s).
- **Abort**: every fetch takes the signal; the websocket closes and `connect` resolves at once.
- **Dependencies**: none new (Node's `WebSocket`, `fetch`, `FormData`).

## Interfaces

```ts
export function discordFactory(opts?: { api?: string; random?: () => number }): AdapterFactory;
export const DISCORD_INTENTS: number;          // 1<<0 | 1<<9 | 1<<12 | 1<<15
export const DISCORD_LIMITS: BridgeLimits;
export function toInbound(type: string, d: Record<string, unknown>, selfId: string): BridgeEvent | undefined;
export function toButton(d: Record<string, unknown>): BridgeEvent | undefined;
export function toPayload(m: OutMessage): Record<string, unknown>;
```

## Test plan

All in `server/test/bridge-discord.test.ts` against `server/test/fakes/discord.ts`, offline.

| Acceptance criterion (from the issue) | Shown by |
| --- | --- |
| Gateway v10: heartbeat, identify, resume; message-content intent documented | "connect identifies with the message-content intent, heartbeats…", "a reconnect request ends the connection; the next one resumes…"; the intent is named here and in `DISCORD_INTENTS` (setup guide: #327) |
| Messages, edits, attachments; button components with interaction replies | "connect identifies … and maps messages, edits and deletes", "a button press becomes a button event and is acknowledged…", "send and edit post text with buttons as components…", "files upload as multipart within Discord's limit…" |
| Rate-limit buckets and gateway reconnect; abort stops it | "a 429 is RetryAfterError, … an empty bucket waits…", "close codes…", "a connection with no heartbeat acks is treated as dead, and abort stops at once" |
| Fake gateway and REST tests, offline | this test file; no `package.json` changes |

## Risks and open questions

- Gateway sends are limited to 120 a minute; the adapter only sends heartbeats, Identify and Resume, far below.
- Identify is limited per day (1,000); the core's backoff and resume keep reconnects from identifying again.
- Sharding is not supported: one connection, fine below 2,500 servers (close 4011 says so plainly).
- Without the Message Content intent Discord closes with 4014 and the bridge shows how to fix it.
