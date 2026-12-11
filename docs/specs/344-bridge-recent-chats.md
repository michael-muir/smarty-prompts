# #344 Bridges: pick a recent chat when linking, not a typed ID

Issue: #344 · Milestone: Phase 10 · Messaging bridges · Requirements: FR-MSG-3 (links), FR-MSG-7 (allow list)

## Goal

Link a chat to a bot by picking it from the chats allowed people recently wrote in, instead of finding and typing
the app's chat ID. Typing an ID still works.

## Scope

- In: the bridge core remembers recent unlinked chats (allowed senders only); the /bridges routes return them to
  the bridge's owner; Settings › Bridges lists them with a Link button; a review scene.
- Out: persisting the list across gateway restarts (it is only a shortcut; the manual field covers a fresh
  start). Slack and Discord adapters don't send a chat name, so their chats show the sender's name or the ID;
  fetching channel names from those apps is a separate change if wanted.

## Design

- `BridgeManager` keeps, per bridge, a map of chat ID → `RecentChat` (`chatId`, `chatName?`, `userName?`,
  `lastSeen`). A message is recorded in `onEvent`, after dedupe and the allow-list check (FR-MSG-7: strangers never
  appear), when the chat has no link. It is stamped with the manager's injected `now` as it arrives, so a busy
  chat queue doesn't reorder it. Names come from the app, so control characters are replaced and they're cut to
  60 characters. At most `MAX_RECENT_CHATS` (10) per bridge, the oldest dropped first. Removing a bridge forgets
  its list.
- `view(bridge)` adds `recentChats`: the remembered chats that still aren't linked, newest first. Linking a chat
  drops it from the list without extra bookkeeping.
- Routes: who wrote where is the owner's business (only the owner links chats, FR-MSG-8), so for anyone else
  every answer leaves `recentChats` out.
- UI: the bridge's Chats section puts the bot picker first, then "Recent chats" (name, ID and "Sam · 4 min ago",
  each with a Link button that links to the picked bot), then "Or type a chat ID" with the existing fields.
  Opening Manage reloads the list so chats written in since the page opened appear. Text and the time line come
  from pure helpers in `bridge-view.ts`.

## Interfaces

- `server/src/types.ts`: `interface RecentChat { chatId: string; chatName?: string; userName?: string; lastSeen: number }`,
  `PublicBridge.recentChats?: RecentChat[]`.
- `manager.ts`: `MAX_RECENT_CHATS`, `BridgeManager.recentChats(bridge): RecentChat[]`.
- `bridge-view.ts`: `recentChatName(c)`, `recentChatLine(c, now)`.
- No new IPC call: the list rides on `listBridges` and every bridge answer.

## Test plan

| Acceptance criterion (from the issue) | Shown by |
| --- | --- |
| The gateway remembers recent unlinked chats each bridge has seen (name, chat id, last seen) | `bridges.test.ts` › "unlinked chats allowed people write in are offered to link, newest first, until linked (#344)" |
| From allowed people only | same test: a stranger's message in chat-2 isn't offered |
| Exposed through the /bridges routes | `bridges.test.ts` › routes test: the owner gets `recentChats`, a team member doesn't |
| Settings offers them as a list to link | review scene `bridge-recent-chats` (dark and light screenshots in the PR); `packages/ui/test/bridges.test.ts` › "a recent chat shows its name…" |
| Manual entry stays as a fallback | review scenes `bridge-manage` and `bridge-recent-chats` show the ID field; existing link route tests |

Other: names with control characters are cleaned; a chat seen again moves to the top keeping its earlier names;
the list is capped; a linked chat drops out; removing the bridge forgets it. Timing uses the injected clock.

## Risks and open questions

- In memory only: after a gateway restart the list is empty until someone writes again. Chosen to avoid writing
  `bridges.json` on every unlinked message.
