# #321 Bridge approvals: in-chat buttons and text replies

Issue: #321 · Milestone: Phase 10 · Messaging bridges · Requirements: FR-MSG-6, FR-TEAM-3 · Design:
[TRD §9](../TRD.md) (10-4), on [#319](319-bridge-access.md) and [#320](320-bridge-streaming.md)

## Goal

An approval card in a bridged run shows in the chat with Approve and Deny buttons and an `approve N` /
`deny N` line; a press or reply from someone who may answer the run answers it; the card shows the result
however it was answered.

## Scope

- In: `server/src/bridges/approvals.ts` (rendering, parsing, the payload map), `sink.input` for button
  presses, text answers in `sink.message`, `mayAnswerRun` in `people.ts`, wiring in `main.ts`, tests.
- Out: each app's own rendering of `OutMessage.buttons` — Block Kit, inline keyboard, Discord components,
  Adaptive Card — and acknowledging a press to the app (Telegram `answerCallbackQuery`, a Discord interaction
  reply): #322–#325. Choice and widget cards stay in the app (their answers aren't a yes or no).

## Design

- **Posting**: the run's `ReplyStream` (#320) passes every entry of the run to `BridgeCards.seen`. A pending
  `approval` entry is posted at once as its own message: "**Approval N:** summary (tool)", "Reply `approve N`
  or `deny N`.", and two `OutButton`s. N counts up per chat, from 1, for as long as the gateway runs.
- **Opaque payloads**: each button's payload is `ap_` plus 12 random base64url characters, mapped in memory to
  the card and the answer. Nothing about the bot, the entry or the run is in it. A payload stops working the
  moment its card is answered, and the map forgets a run's cards once the run ends and their posts are done.
- **Answering**: a `button` event (already through dedupe and the allow list) is looked up by payload and must
  come from the same bridge and chat. A message matching `approve N` / `deny N [reason]` answers the chat's
  pending card N instead of starting a run (so it works while the bot is busy); an unknown N gets "There's no
  approval N waiting here." Either way the answer goes to `gateway.answerApproval`, the same call the app's
  approval route makes, after `mayAnswer`.
- **Who may answer** (FR-TEAM-3): the presser is `senderOf(bridge, userId)` (#319). `mayAnswerRun` is the app
  route's rule: with no team accounts anyone the bridge allows; else the person who started the run, or the
  team's owner and admins when the bot is shared. Anyone else is refused silently (FR-MSG-6 allows "ephemeral
  or silent"; the core has no ephemeral message), with an info line in the log.
- **Result**: when the entry leaves `pending` — answered here, in the app, from another chat, or expired —
  the card's message is edited to "Approved." / "Denied: reason." / "No longer waiting." with no buttons; an app
  that can't edit gets the result as a new message. Posts for one card run in order, so a quick answer can't
  edit a card that isn't posted yet.

## Interfaces

- `approvals.ts`: `cardMessage(body, n, payloads)`, `resultMessage(body, n)`, `parseAnswer(text)`,
  `class BridgeCards { seen(entry, place); byButton(payload); byNumber(bridgeId, chatId, n); forgetRun(runId) }`.
- `people.ts`: `mayAnswerRun({accounts, personId, starter, role, botShared})`.
- `SinkDeps`: optional `mayAnswer(personId, botId, entryId)` and `answerApproval(botId, entryId, decision)`.
- The adapter interface is unchanged: adapters render `OutMessage.buttons` and emit `button` events with the
  payload, as #318 set out.

## Test plan

`server/test/bridge-approvals.test.ts`, offline, real gateway with the `fake` provider (`/tool`).

| Acceptance criterion | Shown by |
| --- | --- |
| Cards render as buttons (per app) plus approve N / deny N text | "a card renders as buttons with opaque payloads plus a text answer…"; per-app rendering in #322–#325 |
| Button payloads are opaque IDs mapped server-side | same test, and "a press of Approve … answers the card" (no entry or bot id in a payload; an old payload does nothing) |
| Only allowed people who may answer the run (FR-TEAM-3) count; others refused | "who may answer…", "someone who may not answer the run is refused silently…" (another member and a stranger) |
| A card answered in the app or elsewhere updates to show the result | "…a card answered in the app updates in the chat" |
| Tests for each path, offline | presses, `approve N`, `deny N reason`, unknown N, refusals, answered elsewhere |

## Risks and open questions

- Card numbers and payloads live in memory: after a gateway restart old buttons do nothing, which is right,
  because the run they belonged to has ended too.
- Silent refusal leaves the presser unsure; an adapter that can answer a press privately (Telegram's callback
  answer, a Discord ephemeral reply, Slack's ephemeral message) could say "Only the person who started this
  can answer." That needs a refusal hook on the adapter, left for the owner to decide.
