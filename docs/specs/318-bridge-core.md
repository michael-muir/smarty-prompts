# #318 Bridge core: store, adapter interface, links, dedupe, reconnect

Issue: #318 · Milestone: Phase 10 · Messaging bridges · Requirements: FR-MSG-1, FR-MSG-3, FR-MSG-9 (and the
filter part of FR-MSG-7) · Design: [TRD §9](../TRD.md) (10-1)

## Goal

The shared core every messaging bridge uses: saved bridges with their tokens in the secret store, one adapter
interface the Slack, Telegram, Discord and Teams adapters implement, links from a chat to a bot, dedupe, the
allow-list drop, reconnect with backoff, and a paced outbound queue. After this, #319–#326 build on it in
parallel without changing these contracts.

## Scope

- In: types in `server/src/types.ts`; `server/src/bridges/` (`adapter.ts`, `backoff.ts`, `dedupe.ts`,
  `links.ts`, `store.ts`, `manager.ts`, `sink.ts`, `routes.ts`); the `/bridges` routes in `http.ts`; wiring in
  `main.ts` with no adapters registered; a fake adapter (`server/test/fakes/bridge.ts`) and tests.
- Out, and where it goes:
  - Team checks on the allow list, sharing a bridge, mapping a platform user to a person (`authorId`): #319.
    The core already drops anyone not on `allow` (FR-MSG-7's filter) and counts them.
  - Streaming replies, Markdown → app markup, splitting at `limits.textLength`, files: #320. Until then the
    sink starts the run and a bot that can't take a message says why in the chat; the answer stays in the app.
  - Approval buttons and `approve N` / `deny N`: #321, through `BridgeSink.input`.
  - The four adapters: #322–#325, each a new `AdapterFactory` added to `factories` in `main.ts`.
  - Settings › Bridges: #326, on the routes below.

## Design

```
app ──► adapter.connect(signal, onEvent) ──► BridgeManager ──► dedupe ──► allow list ──► per-chat queue
                                                                                          │
              adapter.send / edit ◄── outbound queue (retry-after) ◄── Replier ◄── BridgeSink ◄┘ (links.route)
```

- **Store** (`BridgeStore`, `<dataDir>/bridges.json`): one record per bridge, `ownerId` + `visibility` like every
  other owned thing (it is a `Sharing`, so `canSee`/`canEdit`/`canAdmin` apply). Secret values are kept in the
  secret store under `bridge:<id>/<name>`; the record only lists their names (`secretRefs`). One link per chat;
  linking a chat again replaces its link.
- **Manager** (`BridgeManager`): one loop per bridge. Each pass makes an adapter from its factory with the
  bridge's secrets and awaits `connect`. When it ends or fails, it waits `Backoff.next()` and connects again.
  A `"ready"` event resets the backoff. `BridgeAuthError` (credentials refused) and a missing secret stop the
  bridge with `state: "failed"`, no retry, until `POST /bridges/:id/check`. A kind with no factory registered
  is `failed` with "<App> bridges aren't available yet."
- **Inbound order**: `onEvent` → dedupe by `kind:chatId:id` (24 h, in memory, capped at 50,000) → drop unless
  `userId ∈ allow` (counted in `status.dropped`) → queued per chat so one chat's events are handled in order
  while chats don't wait on each other → messages go through `route()`; other kinds to `sink.input`.
- **Links and mentions** (`route`): an unlinked chat answers nobody; the core posts `NOT_LINKED` once per chat
  per run of the bridge, and only to allowed people. In a linked chat, bots named as `@Name` among
  `sink.visibleBots(bridge)` answer in the order named (the group-chat matcher from #37); otherwise the linked
  bot. The linked bot answers in the link's conversation (main or `threadId`); another mentioned bot answers in
  its main conversation.
- **Outbound** (`manager.send/edit`, and the `Replier` handed to the sink): one call at a time per bridge. A
  `RetryAfterError` sets "no call before" for the whole bridge and the call is tried again, up to 4 tries; then
  the error goes to the caller. Calls after a failure still run.
- **Backoff**: 1 s doubling to 60 s, equal jitter (half the step fixed, half random), so the wait is in
  `[step/2, step]`. The app's retry-after wins when longer, even past 60 s. `sleep(ms, signal)` rejects at once
  on abort; every loop and every queued call stops when the bridge's signal fires.
- **Secrets**: tokens never reach the record, a route answer, a status or a log. Errors from `check` and
  `connect` are passed through `redact()` (every secret value replaced); only `BridgeError` messages, written
  for people, reach `status.error` or a route answer. Anything else shows "The connection dropped." / "Couldn't
  reach <App>." and is logged redacted.
- **Sink** (`gatewaySink`, used in `main.ts`): `visibleBots` = bots not hidden that the bridge's owner can see;
  `message` calls `gateway.sendMessage(botId, text, threadId, authorId = bridge owner)`. The gateway still alone
  writes transcript entries. `BotBusyError` / `BotNotFoundError` / `BotRuleError` messages are posted back to the
  chat; anything else is logged and a short reply sent.

## Interfaces

Types in `server/src/types.ts`: `BridgeKind`, `Bridge`, `BridgeLink`, `NewBridge`, `BridgeState`,
`BridgeStatus`, `PublicBridge`, `BridgeFile`, `MessageRef`, `BridgeEvent`, `BridgeInput`, `OutButton`,
`OutMessage`, `BridgeLimits`.

### For adapter authors (#322–#325) — `server/src/bridges/adapter.ts`

```ts
interface BridgeAdapter {
  readonly limits: BridgeLimits;              // textLength, editIntervalMs, canEdit, fileBytes
  connect(signal: AbortSignal, onEvent: (e: BridgeEvent) => void): Promise<void>;
  send(chatId: string, m: OutMessage, signal: AbortSignal): Promise<MessageRef>;
  edit(ref: MessageRef, m: OutMessage, signal: AbortSignal): Promise<void>;
}
interface AdapterFactory {
  kind: BridgeKind;
  secretNames: readonly string[];             // e.g. ["botToken"], ["botToken", "appToken"]
  check(secrets, signal): Promise<{ account: string }>;
  create(bridge: Bridge, secrets): BridgeAdapter;
}
class BridgeError extends Error {}            // message shown to people; no token
class BridgeAuthError extends BridgeError {}  // credentials refused: stop, don't retry
class RetryAfterError extends BridgeError { retryAfterMs: number }
```

Rules for adapters:

- `connect` holds one connection (websocket, long poll loop) and returns or throws when it ends; it never loops
  on reconnect itself — the core does. Emit `{kind: "ready"}` once the connection is up. Resolve promptly on
  abort. An adapter may keep resume state (Telegram offset, Discord session/sequence) on its instance between
  `connect` calls; the core makes a new instance only on start or after a check.
- Every event's `id` is unique for that event in that chat (an edit's id includes the edit time). Repeats are
  fine: the core drops them.
- Don't filter people, look at links or talk to the gateway: emit everything, the core decides.
- Map a 429 or rate-limit message to `RetryAfterError`, and refused credentials to `BridgeAuthError`.
- `OutMessage.text` is Markdown; converting and splitting it is #320's pure `toMarkup` per app.

### For the core's consumers (#319–#321) — `server/src/bridges/manager.ts`

```ts
interface BridgeSink {
  visibleBots(bridge: Bridge): { id: string; name: string }[];
  message(d: Delivery): Promise<void>;        // resolve once accepted, not when the run ends
  input?(bridge: Bridge, e: BridgeInput /* button | edit | delete */, reply: Replier): Promise<void>;
}
interface Delivery { bridge; link: BridgeLink; target: { botId; threadId? }; event /* message */; reply: Replier }
interface Replier { send(m): Promise<MessageRef>; edit(ref, m): Promise<void>; limits: BridgeLimits; signal }
class BridgeManager {
  startAll(); stopAll(); start(id); stop(id); status(id); view(bridge);
  add(input: NewBridge, ownerId, signal); check(id, signal, secrets?); remove(id);
  send(id, chatId, m); edit(id, ref, m); limits(id); supports(kind);
}
```

- #320 replaces `gatewaySink.message` with one that subscribes to the run's events and streams through
  `reply.send` / `reply.edit`, pacing edits by `reply.limits.editIntervalMs`.
- #321 implements `sink.input` for `button` events and parses text replies in `message`.
- #319 extends the allow check in `BridgeManager.onEvent` (team members only), sets `authorId`, and adds the
  share switch (`store.update(id, {visibility})` exists already).

### Store — `server/src/bridges/store.ts`

`list()`, `get(id)`, `create(input, ownerId, account?)`, `secretsOf(id)`, `setSecrets(id, values, account?)`,
`update(id, {name?, allow?, visibility?})`, `link(id, {chatId, botId, threadId?, chatName?})`, `unlink(id, chatId)`,
`remove(id)`. Throws `BridgeStoreError` (shown as 400) for bad input.

### HTTP routes — `server/src/bridges/routes.ts`

| Route | Body | Answer |
| --- | --- | --- |
| `GET /bridges` | | the bridges the caller can see, each a `PublicBridge` |
| `POST /bridges` | `{kind, name, secrets, allow?}` | 201 once the app accepts the credentials; 400 bad input; 502 `{error, reason?: "auth"}` |
| `PATCH /bridges/:id` | `{name?, allow?}` | the bridge (edit rights) |
| `POST /bridges/:id/check` | `{secrets?}` | checked again (new secrets saved when accepted) and restarted |
| `DELETE /bridges/:id` | | 204 with its tokens (owner only) |
| `PUT /bridges/:id/links/:chatId` | `{botId, threadId?, chatName?}` | the bridge; 400 for a bot the caller can't see |
| `DELETE /bridges/:id/links/:chatId` | | the bridge |

## Test plan

All in `server/test/bridges.test.ts`, offline, with the fake app in `server/test/fakes/bridge.ts`.

| Acceptance criterion (from the issue) | Shown by |
| --- | --- |
| Bridge store keyed by owner; add/check/remove routes; credentials checked before saving | "the store keeps tokens in the secret store…", "credentials are checked before saving…", "routes: add, list by access, owner-only delete…" |
| Adapter interface (connect/send/edit/limits) and BridgeEvent types in server/src/types.ts | `npm run typecheck`; the fake adapter implements `BridgeAdapter` |
| Links map a chat to one bot and conversation; @mentions of other visible bots route as in group chats | "a linked chat routes to its bot; @mentions…", "messages from allowed people reach the linked bot once…", "an unlinked chat gets one short reply…" |
| Dedupe by platform message ID (24 h); backoff 1 s to 60 s with jitter; retry-after honoured; every loop stops on AbortSignal | "dedupe drops a repeat for 24 h…", "backoff doubles from 1 s to 60 s…", "a dropped connection reconnects…", "the app's retry-after sets the wait…", "outbound calls wait out the app's rate limit…", "sleep stops at once…", "every loop stops promptly on abort…" |
| Fake adapter tests, offline; no new dependencies | this test file; `package.json` files unchanged |

Other tests: refused credentials stop instead of retrying; a kind with no adapter shows as failed; tokens are
redacted from status, errors and route answers.

## Risks and open questions

- Dedupe is in memory: a gateway restart forgets it. Adapters resume from the app's own cursor (Telegram
  offset, Discord resume, Slack envelope acks), so repeats after a restart should be rare; persisting it can be
  added if a real app shows otherwise.
- "Not linked" is said once per chat per start of the bridge, not once ever.
- A bot other than the linked one, named with @, answers in its own main conversation (not a per-chat one).
- Until #319, a bridged run uses the bridge owner's memory, vault and apps (`authorId = ownerId`).
