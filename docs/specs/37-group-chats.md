# #37 Group chats with several bots

Issue: #37 · Milestone: Phase 6 · Builds on #16 (multiple bots), #131 (bots message each other), #19 and #31 (cards)

## Goal

The user can open a group chat with several of their bots and talk to all of them in one place. A bot answers when
it's mentioned (`@Nova`). Otherwise the room's lead bot answers, and it can pass the conversation to another bot in
the room.

## Decisions (owner, 2026-12-01)

- **Turn-taking:** mentioned bots answer; with no mention, the lead bot answers and may hand off. Every bot answering
  every message was turned down: costs must stay predictable.

## Scope

- **In:**
  - **Rooms:** a name, 2 to 8 member bots and a lead bot. They can be created, renamed, changed (members, lead) and
    deleted.
  - **A room's chat:** the user's messages, and each bot's replies with its name and avatar. Status rows, approval
    cards, choice cards and other cards appear as in a bot's own chat.
  - **Turn-taking:**
    - The bots named with `@` answer, in the order they are named.
    - A message with no mention goes to the lead.
    - A bot can hand off with `hand_off`, up to 3 hand-offs per user message.
  - **What each bot knows:** each bot keeps its own conversation session per room. Before its turn it is told what
    was said in the room since it last spoke, by the user and by the other bots.
  - **Stop:** it stops whichever bot is answering, and the rest of the queue with it.
  - **Busy bots:** a bot already working in its own chat or another room doesn't take a room turn. The room says so
    and moves on to the next bot.
  - **Gateway API, client methods, and the app:** rooms in the sidebar, a room's chat, a New group chat dialog,
    @-mention suggestions in the composer, and room settings.
- **Out:**
  - **Threads, roll back, start fresh, reactions, rating and resuming a cut-off run** in rooms. These keep working in
    bots' own chats. A later issue can bring them to rooms.
  - **Routines that post into a room.**
  - **Bots starting a room, or messaging a room** with `message_bot`.
  - **Search over room chats.**

## Reference

- `docs/FUTURE_FEATURES.md` item 5: "rooms or group chats where several bots take turns".
- The reference app's protocol wasn't captured for rooms. The turn-taking, words and layout here are our own.

## Design

### Server

**`server/src/rooms/store.ts`:** `RoomStore(dataDir)`, saved to `rooms.json`.

- A room is `Room { id, name, botIds, leadId, createdAt, sessions: Record<botId, ConversationSession>, seen:
  Record<botId, number> }`.
  - `sessions`: each bot's own provider session for this room.
  - `seen`: the room chat's `seq` up to which the bot has been told what happened.
- Its methods are `create`, `update`, `remove`, `removeBot`, `get`, `list`, `saveSession` and `markSeen`.
- **Rules:**
  - 2 to 8 bots, all existing, with no repeats.
  - The lead must be a member.
  - Names are 1 to 60 characters.
  - When a bot is deleted, it leaves every room. A room left with fewer than 2 bots stays, and the app says it needs
    another bot. If the lead goes, the first remaining bot becomes the lead.

**The room's chat:** it lives in the transcript store under the log id `room-<id>`. That is never a bot id, because
bot ids never start with `room-`.

- Entries a bot's run writes there carry `speaker: botId`. `TranscriptEntry` gains `speaker?: string`.
- A deleted room's log is deleted with it.

**Gateway: one generalized run.** `execute` gets a target:

- `logId`: where entries go (the bot's id, or the room's log id);
- `loadSession`/`saveSession`: the session to resume and where to save it;
- `speaker`: set on every entry.

A bot's own chat passes its id and its main or thread session, as today. A room passes its log id, the room's
session for that bot, and `speaker`. Everything else is shared, so approvals, cards, secrets, the vault, connectors,
routines and peers work in rooms unchanged:

- `ActiveRun` stays keyed by bot: a bot is busy wherever it works.
- `active.has(room)` isn't used. A room's queue is held separately in `roomRuns`.

**Turn-taking** (`server/src/rooms/turns.ts`, pure):

- `mentions(text, bots)` gives the room's bots named as `@Name`, in order of first mention.
  - Matching ignores case.
  - A name with spaces is matched by its whole name.
  - The longest name wins (`@Nova Prime` over `@Nova`).
  - An unknown `@x` is plain text.
- `firstTurns(text, room, bots)` gives the mentioned bots, or `[leadId]` when none are mentioned.
- A room's queue for one user message, `RoomRun { roomId, queue: botId[], handoffs, controller }`, runs one bot at a
  time:
  - Each bot's prompt is `roomPrompt(room, bots, entries since seen[bot], botId)`. It says "You're in the group chat
    "<name>" with <other bots>." and lists the new lines (`User: …`, `Nova: …`). The latest user message comes last,
    followed by who was asked to answer.
  - After the bot's turn, `seen[bot]` moves to the room's latest `seq`.
- **`hand_off({ bot, message })`:**
  - It's a hosted tool, offered only in room runs.
  - It adds the named bot to the end of the queue, with the message as what it's asked.
  - It's refused for a bot outside the room, for the caller itself, and after 3 hand-offs for this user message.
  - The room shows a notice: "Nova asked Pixel: …".
- **Busy or deleted bots:** a queued bot that is busy elsewhere or deleted is skipped. The room gets a notice ("Pixel
  is busy in its own chat, so it didn't answer.").
- **Stop:** it aborts the current bot's run and empties the queue.
- **One user message at a time:** while a room's queue is running, `POST /rooms/:id/messages` answers 409.

**Instructions:** a room run's instructions add one paragraph:

- the room, the other bots, and that the user sees every reply;
- to answer only what was asked of it;
- to use `hand_off` when another bot in the room is better placed.

**HTTP** (`http.ts`):

| Route | What |
| --- | --- |
| `GET /rooms` | Every room as `PublicRoom` (no sessions), with `working: botId \| null` |
| `POST /rooms` | `{name, botIds, leadId?}`. Returns 201 with the room. |
| `PATCH /rooms/:id` | `{name?, botIds?, leadId?}` |
| `DELETE /rooms/:id` | 204; 409 while it's answering |
| `GET /rooms/:id/transcript?since=N` | The room chat, as for a bot |
| `GET /rooms/:id/events?since=N` | Server-Sent Events, as for a bot |
| `POST /rooms/:id/messages` | `{text, clientNonce?, cardKinds?}`. Returns 202 `{entryId}`; 409 while it's answering. |
| `POST /rooms/:id/interrupt` | 202; 409 when idle |
| `POST /rooms/:id/approvals/:entryId`, `/choices/:entryId`, `/cards/:entryId` | Answers, as for a bot |

Activity: a room's turn is a run of its bot, so the bot activity stream fires as each turn starts and ends. The app
reads `GET /rooms` then, whose `working` says which room is answering. The activity shape is unchanged.

### App

- **Sidebar:** a "Group chats" section under the bots. Each room has a stack of its bots' avatars, its name, and
  "working" while it's answering. A + button opens New group chat.
- **New group chat dialog:** a name, checkboxes for 2 to 8 bots, and which of them leads (it defaults to the first
  chosen).
- **The room's chat:**
  - It reuses the chat view.
  - A bot's rows show its avatar and name above its first reply in a run.
  - Notices show hand-offs and skipped bots.
- **Composer:**
  - The placeholder is "Message <room>. Use @ to ask a bot".
  - Typing `@` suggests the room's bots, chosen with the arrow keys and Enter.
- **Header:** the room's name, with a menu holding Rename, Members and lead, and Delete (which confirms first).

## Interfaces

```ts
interface Room { id: string; name: string; botIds: string[]; leadId: string; createdAt: number;
  sessions: Record<string, ConversationSession>; seen: Record<string, number> }
interface PublicRoom { id: string; name: string; botIds: string[]; leadId: string; createdAt: number;
  working: string | null }
interface NewRoom { name: string; botIds: string[]; leadId?: string }
interface RoomChange { name?: string; botIds?: string[]; leadId?: string }
TranscriptEntry.speaker?: string
RunRequest.room?: { handOff(bot: string, message: string): { ok: boolean; text: string } }
mentions(text, bots): string[]; firstTurns(text, room, bots): string[]; roomPrompt(...): string
```

## Test plan

| Acceptance criterion (issue: "Bot turn-taking in shared rooms") | Shown by |
| --- | --- |
| Rooms with several bots | `rooms store: rules for members, lead, names; a deleted bot leaves its rooms` |
| Turn-taking | `turns: mentions in order, longest name, unknown @ is text`; `rooms: a message with no mention goes to the lead`; `rooms: mentioned bots answer in order, each told what the others said` |
| Hand-offs | `rooms: hand_off queues the other bot with the message, at most 3 times` |
| Busy and stop | `rooms: a busy bot is skipped with a notice`; `rooms: Stop ends the turn and the queue` |
| Cards in rooms | `rooms: an approval card in a room is answered through the room` |
| App | `app rooms` tests (mention suggestions, the dialog's rules, sidebar rows); review scenes `room-chat`, `room-new`; manual check |

## Risks and open questions

- **Cost:** a chain of mentions and hand-offs can run up to (mentions + 3) bot turns per user message. Mentions are
  the user's choice. Hand-offs are capped.
- **Context size:** each bot is told only what it missed, and that is clipped to the newest 12,000 characters, as
  `read_bot_chat` does.
