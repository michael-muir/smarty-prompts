# #131 Bots can check on, read and message each other

Issue: #131 · Requested by the owner on 2026-11-29, who approved this plan

## Goal

Ask any bot "what is Starry doing?" or "ask Starry for the report" and get a real answer. The bot checks on Starry,
reads Starry's chat or messages Starry, without the user going between them.

## How Grok Bot does it

Grok Bot's app files (`reference/raw/proto-schemas.txt`) show the tools a bot's AI has for other bots:

- `get_agent_status(agent_ids)`: for each bot, its name, whether a turn is in flight, how the last one ended, and
  when it was last active.
- `read_agent_transcript(agent_id, mode, max_turns)`: the bot's chat as text, and whether it was cut short.
- `send_to_agent(agent_id, message, …)`: delivers a message to another bot (or the main bot), which starts working
  on it.
- `create_agent` and `stop_agent`. These are out of scope here.

Bots don't share a room. The message arrives in the receiving bot's own chat. We do the same.

## Scope

- In:
  - three tools, for every bot and every AI (the built-in loop, Claude, Codex, Cursor);
  - messages from bots in the receiving bot's chat;
  - a chain limit.
- Out:
  - creating and stopping bots (a later issue; stopping one will need the user's approval);
  - threads. The tools see and write only each bot's main chat.

## Design

### The tools

They're defined once, in `server/src/peers/tools.ts`, and offered in every run.

| Tool | Inputs | Gives back |
| --- | --- | --- |
| `list_bots` | none | Every bot, the caller marked "(you)". For each: name, id, AI and model, main or not, "working on: <its latest message>" or "idle", how its last task ended (finished, stopped, failed), when it was last active |
| `read_bot_chat` | `bot` (name or id), `turns` (1–20, default 5) | The bot's latest turns of its main chat as plain text, oldest first, and a note when earlier turns or long text were cut |
| `message_bot` | `bot`, `message`, `wait` (default true) | With `wait`: the bot's reply once its run ends, or a note that it's still going after 5 minutes. Without: that the message was sent |

Status rows read "Checked your bots", "Reading Starry's chat" and "Messaging Starry".

How the chat reads, one line per entry:
- `User: …`, or `From Pixel (a bot): …` for a message from a bot;
- `Starry: …` for its replies;
- `[step: Running npm test]`, with "(failed)" when it failed;
- `[asked the user to approve: … (approved)]`;
- `[asked the user: … (answered "B")]` and `[showed a form card (answered)]`;
- `[error: …]`;
- `(still working)` when a run is going.

A card's answers aren't included, and a secret card shows only the secret's name. Long lines are clipped to 2,000
characters. The whole reply keeps its newest 12,000 characters.

**Secrets:** a bot's transcript never holds a secret's value. Secret cards store only whether one was saved, and the
bot's own model never sees the values (#20), so its replies can't contain them. So reading a chat exposes no secret,
and the tool doesn't open the keychain.

### Messaging

- `Gateway.messageFromBot(from, to, text, {hop, cardKinds})` records the message in the receiver's main chat as a
  `user_message` with `from: { botId, name, avatar }`, then starts a run, as `sendMessage` does.
- The receiving bot's prompt says who it's from: `Message from your fellow bot Pixel (not the user): …`. It answers
  in its own chat, and its own approval cards apply as usual.
- **No self-messages:** a bot can't message itself.
- **Busy:** a bot that's already working isn't interrupted. The sender is told "Starry is busy right now; check later
  or read its chat." This also stops two bots waiting on each other: the second message is refused instead of
  deadlocking.
- **Chain limit:** a run the user starts is hop 0. A run started by a bot's message is one hop more than the
  sender's. `message_bot` is refused from a run at hop 3, so a chain stops after 3 hops.
- **Waiting:** the sender waits for the receiver's run to end, at most 5 minutes, and stops waiting if its own run is
  stopped. The reply is the receiver's text from that run (12,000 characters at most), or its error. Stopping the
  sender doesn't stop the receiver.
- Card kinds: the receiver's run gets the sender's run's card kinds (it's the same app).

### One set of app tools for every AI

The tools for the user's computer (#112/#114) and these share their plumbing. A new `server/src/hosted-tools.ts`
defines:
- `HostedTool`: a name, a description, params, a summary, and a call that never throws;
- `HOSTED_TOOLS` (the computer tools, then the bot tools), `hostedToolNamed` and `offered(def, access)`.

`ToolAccess` is `{ local?, peers?, requestApproval }`. Each provider now goes through it instead of `LOCAL_TOOLS`:
- **Claude:** the in-process MCP server; the bot tools are allowed without Claude's own card.
- **Codex:** dynamic tools. A Codex thread fixes its tools when it starts, so threads started before this change don't
  have the bot tools until the conversation starts fresh.
- **Cursor:** the per-run MCP server, now opened when the run has either kind of tool. Calls run ahead at Cursor's
  permission request, as the computer tools do, so a 5-minute wait isn't cut off by Cursor's MCP timeout of about
  60 s.
- **The built-in loop:** `peerTools` beside `localTools`. These are read-only to the loop: the receiving bot's own
  cards ask the user.

`RunRequest.peers?: PeerAccess` carries the run's access. The gateway builds it for every run (`peersFor`).

**Gemini:** the tools' input schemas say `additionalProperties: false`, which Gemini rejects, failing the whole
request. The computer tools had the same latent bug. `declaration()` in `agent/gemini.ts` now leaves that key out at
every depth, and keeps property names as they are.

### The app

A message from a bot shows in the receiver's chat on the user's side, with a small "From Pixel" line and the sender's
avatar above the bubble. It doesn't group with the user's own messages.

## Interfaces

```ts
// server/src/types.ts
| { kind: "user_message"; text: string; clientNonce?: string; from?: MessageSender }
export interface MessageSender { botId: string; name: string; avatar: Avatar }
export interface PeerAccess {
  list(): string;
  read(bot: string, turns: number): { ok: boolean; text: string };
  message(bot: string, text: string, opts: { wait: boolean; signal: AbortSignal }): Promise<{ ok: boolean; text: string }>;
}
// RunRequest
peers?: PeerAccess;
```

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| "What is X doing?" is answered from X's status and chat | `peers.test.ts`: the status list and chat text from fixtures; gateway test: `list` and `read` through a real gateway; live check |
| "Ask X …" gets X's reply back | Gateway test: a fake bot messages another and gets its reply; live check |
| No self-messages; chains stop at 3 hops; a busy bot is refused | Gateway tests |
| Every provider | `hosted-tools.test.ts` (offered and named); Claude, Codex and Cursor tests list the bot tools and run one; live check with the built-in loop and Claude, and Codex and Cursor if signed in |
| The message shows as from the bot | `rows.test.ts`: a message from a bot doesn't group with the user's; review screen |

## Manual check (2026-11-29, Windows)

An isolated gateway (its own `DATA_DIR`, port 8899, plain-folder computers) had four bots, one on each AI:
SmartyPrompt (Claude), Starry (Codex), Pixel (Gemini, built-in loop) and Comet (Cursor). Each message went over the
gateway's HTTP API.

1. **Read a chat (Gemini).** Starry was told "the code word is PLUMTREE". Pixel was asked "What is Starry doing?".
   Its steps were "Checking your bots" and "Reading starry's chat". It answered: "Starry is currently idle. In its last
   task about a minute ago, it acknowledged a request from you to remember the code word "PLUMTREE"."
   - The first try failed with Gemini's 400 on `additionalProperties`. Hence the fix above.
2. **Message and wait (Gemini to Codex).** "Ask Starry to tell you the code word." Pixel's step was "Messaging starry",
   then it said: "I asked Starry for the code word, and it replied: **PLUMTREE**." Starry's chat shows
   "From Pixel: What is the code word?" and its reply.
3. **Codex to Claude.** Starry was asked to ask SmartyPrompt for the capital of Australia. Its steps were "Checking
   your bots" and "Messaging smarty". It said "SmartyPrompt answered: **Canberra**." SmartyPrompt's chat shows
   "From Starry: …" and its reply ("Hi Starry! …").
4. **Claude reading.** SmartyPrompt was asked what Pixel had been doing. Its step was "Reading Pixel's chat". It gave
   an accurate two-sentence summary, including Pixel's earlier errors and the PLUMTREE exchange.
5. **Cursor to Codex.** Comet was asked to get the code word from Starry. Its step was "Messaging Starry", and it said
   "Starry said the code word is **PLUMTREE**." The call ran at Cursor's permission request.

The unit tests cover self-messages, busy bots, the 3-hop limit and stopping the sender: Peers through the gateway.
The review's new "peers" screen shows Nova's message with "From Nova" and Nova's face.

## Risks and open questions

- **No card for messaging a bot.** CLAUDE.md asks for an approval card or a standing grant for anything outside the
  bot's workspace. Messaging another bot is treated as a standing grant: it stays among the user's own bots in the
  app, everything it causes shows in that bot's chat, and the receiver's own cards still guard anything that acts
  outside its workspace.
- **Resuming resets the chain.** A resumed run (#22) and a thread reply start at hop 0. Both need the user (the
  Resume button, a message), so they're a new chain, not a continued one.
- **Cursor in a container** now starts its relay on every run, for the bot tools. When the relay can't start, the run
  goes on without the tools after up to 20 s. The bot image always has Python (checked by `verify-image`).

- Codex threads started before this change don't get the tools until the conversation starts fresh.
- Two bots could keep messaging each other while each is idle, one hop at a time. The chain limit stops a chain started
  from one message, and each new chain needs the user.
