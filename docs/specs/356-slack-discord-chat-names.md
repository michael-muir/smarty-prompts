# #356 Slack and Discord channel names for recent chats and links

Issue: #356 · Milestone: Phase 11 · More chat apps · Requirements: FR-MSG2-7 · Design: TRD §10 (11-6)

## Goal

Recent chats and links on Slack and Discord bridges show channel and person names, not IDs.

## Scope

- In: `chatInfo(chatId, signal)` on `SlackAdapter` and `DiscordAdapter`; the Slack and Discord fakes answer the
  lookups; the guide lists the new Slack scopes.
- Out: the cache, TTL, retry interval, one-lookup-per-chat, logging and filling `chatName` in `view()`: all in the
  core from #351 (`BridgeManager.lookup`), unchanged here. Other adapters' names: #352 to #355.

## Design

**Slack.** `conversations.info {channel}`. A DM (`is_im`) then asks `users.info {user}` and uses the profile's
display name, else the real name, else the username. A group DM (`is_mpim`) turns Slack's generated
`mpdm-ana--bo-1` into `ana, bo`. Anything else is `#name`. Scopes: `channels:read`, `groups:read`, `im:read`,
`mpim:read` (plus `users:read`, already required).

**Discord.** `GET /channels/{id}` through the adapter's rate-limit buckets. Type 1 (DM) is the recipient's global
name, else username; type 3 (group DM) its name, else the recipients. Any other channel is `#name`, with the server
name from `GET /guilds/{id}` as `#name (Server)`. Server names are cached on the adapter (one call per server); a
server lookup that fails leaves the server out and is logged rather than failing the channel's name.

**Errors.** A lookup must never stop the bridge, so both adapters turn `BridgeAuthError` (Slack's `missing_scope`,
`invalid_auth`, a Discord 401) into a plain `BridgeError`. The core then keeps the ID, retries at most hourly and
logs the failure. Rate limits stay `RetryAfterError` so the paced queue waits. Errors carry Slack's error code,
never a token.

## Interfaces

- `SlackAdapter.chatInfo(chatId, signal): Promise<ChatInfo>`, `DiscordAdapter.chatInfo(chatId, signal)`.
- `groupDmName(name)` exported from `slack.ts` for tests.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Slack `conversations.info` (`#name`), DMs via `users.info` | `bridge-chat-names.test.ts` "Slack chatInfo names channels, private channels, DMs by display name and group DMs" |
| Discord `GET /channels/{id}` with server name, DMs via recipients | "Discord chatInfo names server channels with their server, DMs by person, group DMs by people" |
| Cached 24 h, one lookup at a time, failure falls back to the ID, retried hourly, logged | Core, unchanged: `bridge-core-apps.test.ts` "chat names come from chatInfo, cached 24 h per bridge; failures are retried at most hourly"; adapters' side: the two "plain error" tests |
| Existing links get a name on connect; renames refresh within a day | Core `view()` lookups (#351), same test |
| Guide lists the scopes; missing scopes don't stop the bridge | `docs/bridges.md` Slack section; "Slack chatInfo: a missing scope or refused token is a plain error…" |
| Fake Slack and Discord tests, offline | `test/fakes/slack.ts`, `test/fakes/discord.ts` extended; all tests on 127.0.0.1 |

## Risks

- Existing Slack installs lack the read scopes until reinstalled; they keep showing IDs (logged hourly per chat).
