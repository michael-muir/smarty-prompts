# #351 Bridge core for more apps: new kinds, button limits, closed windows, chat names, webhooks

Issue: #351 · Milestone: Phase 11 · More chat apps · Requirements: FR-MSG2-1, FR-MSG2-6, FR-MSG2-7 (core side),
FR-MSG2-8 (fields contract) · Design: [TRD §10](../TRD.md#10-phase-11-design) (11-1)

## Goal

Give the bridge core what the WhatsApp, Matrix and Signal adapters need, before any of them exists, so that the
adapters (#352–#354), channel names (#356) and the Settings UI (#357) can be built in parallel against fixed
contracts without touching the core again. The four existing adapters keep working unchanged.

## Scope

- In:
  - `BRIDGE_KINDS` gains `whatsapp`, `matrix`, `signal`; stores, routes and the app's IPC check accept them.
  - `BridgeLimits.buttons` / `buttonTitle`; buttons that don't fit are left off (cards keep `approve N` / `deny N`).
  - `WindowClosedError`, the adapter's `windowNotice`, and held replies delivered on the chat's next message.
  - Optional `chatInfo(chatId)`, cached 24 h per bridge (failures retried at most hourly), filling `chatName` on
    recent chats and links, and `encrypted` on recent chats.
  - The shared webhook route `GET|POST /bridges/:id/:kind/webhook` in `http.ts`; Teams moves onto it.
  - Contracts the follow-on issues need so they don't collide in the core: plain settings (`Bridge.config`),
    declared form fields (`AdapterFactory.fields`, `GET /bridges/apps`), the bridge's `webhookUrl`, a small saved
    adapter state (`AdapterHost.state`), and the bridge status `notice`.
- Out (and where it goes instead):
  - The adapters themselves: WhatsApp #352, Matrix #353, Signal #354, compose #355.
  - Slack and Discord `chatInfo`: #356.
  - Add-dialog fields, webhook URL and verify token to copy, QR step: #357. Here the UI only gains names and hints
    for the new kinds (required by its `Record<BridgeKind, …>` maps); `BRIDGE_APPS` still offers the four apps.
  - Persisting held replies across a gateway restart: they stay in the bot's chat (the transcript), which is the
    record; a restart only loses the pending delivery. Revisit if people miss them.

## Design

### Kinds

`BRIDGE_KINDS = ["slack", "telegram", "discord", "teams", "whatsapp", "matrix", "signal"]`. A saved bridge of a kind
with no factory on this gateway shows "WhatsApp bridges aren't available yet." as before (`LABELS` names each app).
`bridges.json` gains only optional fields, so files written before this change load unchanged.

### Button limits (FR-MSG2-1)

`BridgeLimits.buttons?` (most per message, 0 = none) and `buttonTitle?` (most characters). Absent means "no limit the
core needs to know", so the four existing adapters are unaffected. `fitButtons(message, limits)` (pure) drops a
message's buttons when there are more than `buttons` or any label is longer than `buttonTitle`; `BridgeManager.send`
and `edit` apply it to everything that goes out. Approval cards always carry the `Reply approve N or deny N.` line,
so a card without buttons still works (Signal: `buttons: 0`; Matrix: `buttons: 0`, reactions handled by its
adapter; WhatsApp: `buttons: 3, buttonTitle: 20`, which "Approve" / "Deny" fit).

### Closed windows (FR-MSG2-3, core side)

- An adapter's `send` throws `WindowClosedError` when the app won't take a free-form message in that chat now.
- `BridgeManager.send` then **holds** the message in that chat's in-memory queue and returns a placeholder ref
  (`{chatId, id: "held:<n>"}`), so the reply stream and approval cards carry on as if it was posted. Once a chat
  has held messages, later sends to it are held too, behind them, so order is kept.
- On the first held message of a closed window the core calls the adapter's optional `windowNotice(chatId)` once
  (through the paced queue). If it throws a `BridgeError` ("Set a message template…"), the message becomes the
  bridge status's `notice`.
- The next inbound event from an allowed person in that chat (message, button, edit, delete) first **releases** the
  queue: each held message is sent in order, then the event is handled. The adapter must record the inbound time
  before calling `onEvent`, so its window is open by then. If a send still throws `WindowClosedError`, the rest stay
  held and the chat will be told again. Releasing clears the bridge's `notice`.
- `edit` of a held ref changes the waiting message; once delivered, the held ref maps to the posted one (last 500
  remembered) so a later edit reaches the app. An edit that throws `WindowClosedError` is held as a new message.
- At most `MAX_HELD` (50) messages wait per chat; the oldest is dropped (logged). Stopping or restarting the bridge
  drops the queue; the replies stay in the bot's chat.

### Chat names (FR-MSG2-7, core side)

`BridgeAdapter.chatInfo?(chatId, signal): Promise<{name?, encrypted?}>`. The manager keeps a per-bridge cache (kept
across reconnects, dropped with the bridge, at most 1,000 chats). A lookup runs in the background through the paced
queue when an allowed person writes in an unlinked chat and whenever a bridge is viewed (each link and recent chat),
only while the bridge is connected, and only if the cached answer is older than `CHAT_INFO_TTL_MS` (24 h) or a
failure older than `CHAT_INFO_RETRY_MS` (1 h). A stale name keeps showing while it's refreshed; a failure keeps the
last good name, else the ID. `view()` fills `links[].chatName` (the cached name wins over the one saved with the
link) and `recentChats[].chatName` / `encrypted`. Names are cleaned like #344's (no control characters, 60 chars)
and never written to `bridges.json`. All times come from the manager's injected `now`.

### Shared webhook route

`http.ts` answers `GET` and `POST /bridges/:id/:kind/webhook` (and the `/api/v1/` alias) before the gateway's own
auth: the app's signature or JWT is the authorization, checked by the adapter. The request is passed as a
`WebhookRequest` (`method`, lower-cased `headers`, `query`, raw `body` bytes up to the gateway's body limit) to
`BridgeManager.webhook(id, kind, req)`, which answers 404 when there's no bridge of that id and kind, 503 while the
bridge isn't connected (the apps retry), 500 if the adapter throws (logged), else the adapter's `WebhookAnswer`:
JSON `body`, or `text` sent as `text/plain` (a verification challenge).

Teams implements `webhook(req)` and no longer needs `TeamsHub`; it parses the raw body exactly as `readJson` did
(empty or unreadable is `{}`, so the JWT check decides). Its first address, `POST /bridges/:id/teams/messages`, stays
as an alias because Azure Bots are already configured with it, and `teamsEndpoint` still returns it.

### Plain settings, fields, webhook URL, state

- `Bridge.config?` / `NewBridge.config?`: plain settings by name (homeserver URL, phone number ID, template name).
  Never a secret. The store checks names like secret names, values one line up to 2,000 characters, at most 20.
- `AdapterFactory.fields?: BridgeField[]` (`name`, `label`, `secret`, `required`, `hint?`, `default?`). Without it,
  each of `secretNames` is a required secret (`fieldsOf`). On add and check the manager takes the required secrets
  (`secretNames`), optional secret fields when given, and plain fields as `config` with defaults filled; a missing
  required one is refused before the app is asked. `check(secrets, signal, config)` gets the config.
- `GET /bridges/apps` → `BridgeApp[]` (`kind`, `fields`, `webhook`) for the factories on this gateway.
- `AdapterFactory.webhook?: true` marks apps that receive at the shared route; with `GATEWAY_PUBLIC_URL` set, their
  bridge views carry `webhookUrl` (`<public>/bridges/<id>/<kind>/webhook`). Teams sets it too (additive).
- `create(bridge, secrets, host)` gets an `AdapterHost`: `state.get()` / `state.set(value)` keep one small JSON value
  per bridge in `<dataDir>/bridge-state/<id>.json` (atomic write, at most 256 KB, removed with the bridge), and
  `publicUrl`.
- `POST /bridges/:id/check` takes `{secrets?, config?}`; new config replaces the old whole.

## Interfaces

`server/src/types.ts`:

```ts
export const BRIDGE_KINDS = ["slack", "telegram", "discord", "teams", "whatsapp", "matrix", "signal"] as const;
interface BridgeLimits { textLength; editIntervalMs; canEdit; fileBytes; buttons?: number; buttonTitle?: number }
interface Bridge { …; config?: Record<string, string> }
interface NewBridge { …; config?: Record<string, string> }
interface BridgeStatus { …; notice?: string }
interface RecentChat { …; encrypted?: boolean }
interface PublicBridge { …; webhookUrl?: string }
interface BridgeField { name: string; label: string; secret: boolean; required: boolean; hint?: string; default?: string }
interface BridgeApp { kind: BridgeKind; fields: BridgeField[]; webhook: boolean }
interface ChatInfo { name?: string; encrypted?: boolean }
interface WebhookRequest { method: "GET" | "POST"; headers: Readonly<Record<string, string>>;
  query: Readonly<Record<string, string>>; body: Uint8Array }
interface WebhookAnswer { status: number; body?: unknown; text?: string }
```

`server/src/bridges/adapter.ts`:

```ts
interface BridgeAdapter {
  …existing…
  chatInfo?(chatId: string, signal: AbortSignal): Promise<ChatInfo>;
  windowNotice?(chatId: string, signal: AbortSignal): Promise<void>;
  webhook?(req: WebhookRequest): Promise<WebhookAnswer>;
}
interface AdapterHost { state: { get(): unknown; set(value: unknown): void }; publicUrl: string | undefined }
interface AdapterFactory {
  …existing…
  fields?: readonly BridgeField[];
  webhook?: boolean;
  check(secrets, signal, config?): Promise<{ account: string }>;
  create(bridge, secrets, host?: AdapterHost): BridgeAdapter;
}
class WindowClosedError extends BridgeError {}
function fieldsOf(f: AdapterFactory): BridgeField[];
```

`server/src/bridges/manager.ts`: `ManagerOptions.publicUrl?`, `BridgeManager.apps()`, `.webhook(id, kind, req)`,
`.check(id, signal, secrets?, config?)`, `.holding(id, chatId)`, `.chatName(id, chatId)`; `fitButtons`,
`webhookUrl`, `CHAT_INFO_TTL_MS`, `CHAT_INFO_RETRY_MS`, `MAX_HELD`, `HELD_PREFIX`.

`server/src/bridges/store.ts`: `create({…, config?})`, `setSecrets(id, values, account?, config?)`, `stateOf(id)`,
`setState(id, value)`, `MAX_STATE_BYTES`.

Routes: `GET /bridges/apps`; `POST /bridges` and `POST /bridges/:id/check` accept `config`;
`GET|POST /bridges/:id/:kind/webhook` (no gateway token). Removed: `TeamsHub` and `bridges.teams` in `HttpDeps`.

### What each follow-on issue builds on

| Issue | Uses |
| --- | --- |
| #352 WhatsApp | `fields` (phone number ID, template, language as plain; access token, app secret as secrets), `webhook: true` + `webhook(req)` (GET verify with `text`, POST with raw body for `X-Hub-Signature-256`), `WindowClosedError` + `windowNotice` (template; throw `BridgeError` without one), `host.state` for last-inbound times and the generated verify token, `limits.buttons: 3, buttonTitle: 20, canEdit: false` |
| #353 Matrix | `fields` (homeserver plain, access token secret), `host.state` for `next_batch`, `chatInfo` (`m.room.name`, `encrypted` from `m.room.encryption`), `limits.buttons: 0` |
| #354 Signal | `fields` (server URL default `http://signal-cli:8080`, number; no secrets), `limits.buttons: 0, canEdit: false` |
| #356 Slack, Discord names | `chatInfo` only; the cache and `view()` already fill names |
| #357 UI | `GET /bridges/apps` for fields, `PublicBridge.webhookUrl`, `BridgeStatus.notice`, `RecentChat.encrypted`, `config` on add and check |

Each adapter adds its factory to `main.ts`'s list; nothing else in the core changes.

## Test plan

| Acceptance criterion (from the issue) | Shown by |
| --- | --- |
| `BRIDGE_KINDS` gains the three; stores and routes accept them; old stores load unchanged | `bridge-core-apps.test.ts` "whatsapp, matrix and signal are bridge kinds; stores saved before #351 load unchanged"; `bridges.test.ts` routes test (kind list) |
| `buttons` / `buttonTitle`; approvals fall back to the text line | "buttons that don't fit the app's limits are left off…", "a card sent through a bridge whose app has no buttons goes out as text" |
| `WindowClosedError`: notice instead of the reply, reply kept | "a closed window holds replies, tells the chat once, and delivers them in order…", "a notice the adapter can't send shows on the bridge's status…", "still closed after a message…" |
| Optional `chatInfo`, cached 24 h per bridge, fills `chatName` | "chat names come from chatInfo, cached 24 h per bridge; failures are retried at most hourly", "adapters without chatInfo keep the names their events carry" |
| Shared webhook route; Teams on it with no behaviour change | "webhooks reach the running adapter of that bridge and kind only, raw", "GET and POST /bridges/:id/:kind/webhook need no gateway token…"; every existing `bridge-teams.test.ts` test, now through `webhook(req)`, plus `/teams/webhook` beside `/teams/messages` over HTTP |
| Unit tests with a fake adapter, offline | All of the above use `test/fakes/bridge.ts` (extended with closed windows, `chatInfo`, `webhook`, fields) and an injected clock |

Other tests: declared fields and config defaults, a required setting missing, check replacing or keeping config,
factories without fields as before, adapter state surviving a reopen and removed with the bridge, the state size cap.

## Risks and open questions

- Held replies are in memory. A restart or a credentials check drops pending deliveries (the transcript keeps them).
- `view()` starts background lookups, so listing bridges can call the app; the cache bounds it to one call per chat
  per day (per hour after a failure).
- The webhook route is unauthenticated by design; a request to a bridge that isn't connected is answered 503
  without reading further than the body limit. Each adapter must verify before it parses.
