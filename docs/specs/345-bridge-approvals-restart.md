# #345 Bridges: approval buttons keep working after a gateway restart

Issue: #345 · Milestone: Phase 10 · Messaging bridges · Requirements: FR-MSG-6 (approvals in chat)

## Goal

An Approve/Deny press or an `approve N` / `deny N` reply in a bridged chat still finds its card after the gateway
restarts. A card that still waits is answered. One that doesn't (answered, or expired) says so in the chat and
loses its buttons.

## Scope

- In: save the card mapping (button ids, chat numbers, posted message) to a file; read each card's live state
  from the transcript when someone answers; replies for cards that aren't waiting; per-chat numbers carry on
  after a restart.
- Out: keeping runs alive across a process restart. The gateway already closes leftover cards as `expired` on
  startup (`closeLeftovers`), so after a full restart the usual answer is "no longer waiting". The saved mapping
  also covers any case where the card still waits, such as a restart of the bridge core alone, which the tests
  simulate.

## Design

- `BridgeCards` (`approvals.ts`) takes `{ file?, now? }`. Each card is saved: bridge, chat, bot, entry, run, number,
  state, posted message ref, its two random payloads, when it was posted, and whether its post already shows the
  result. Per-chat counters are saved too, so numbers don't repeat. The card's text is not saved, only ids.
  Writes go to a temp file and are then renamed into place. A write that fails is logged, and the cards keep
  working in memory.
- Cards are no longer forgotten when their run ends: they lose their live replier but stay known, so a late press
  gets an answer. They're pruned after `CARD_TTL_MS` (7 days, by the injected clock), and beyond
  `MAX_SAVED_CARDS` (500) the oldest finished ones go first.
- `byButton` and `byNumber` return cards in any state (`byNumber` the newest for that number).
- The sink's new `respond()` reads the card's state from the transcript through the new `SinkDeps.approval`. If it
  is pending, the card is answered as before, after the FR-TEAM-3 check, and a refusal stays silent. Otherwise
  the chat gets "Approval N was already approved." / "…denied." / "…is no longer waiting.", and `settle()` edits
  the post to its result with no buttons. Where the app can't edit, it posts the result. A card read back after
  a restart has no replier of its own, so the reply of the event that asked is used. `showsResult` makes this
  happen once.
- `resultMessage` no longer doubles a full stop after a reason that ends a sentence ("The run was stopped.").
- `main.ts` passes `approval` (from the transcript store) and `cardsFile: <dataDir>/bridge-cards.json`.

## Interfaces

- `approvals.ts`: `new BridgeCards({ file?, now? })`, `settle(card, body, reply?)`, `notWaiting(n, state)`,
  `MAX_SAVED_CARDS`, `CARD_TTL_MS`, `type ApprovalBody`; `BridgeCard` gains `payloads`, `at`, `showsResult?`, and
  `reply` becomes optional.
- `SinkDeps`: `approval?(botId, entryId): ApprovalBody | undefined`, `cardsFile?: string`, `now?: () => number`.
- New file `<dataDir>/bridge-cards.json` (ids only, no card text).

## Test plan

| Acceptance criterion (from the issue) | Shown by |
| --- | --- |
| Buttons keep working after a restart while the approval is pending | `after a restart, a saved card's button and \`approve N\` still answer it while it waits (#345)` |
| `approve N` replies keep working | same test (`deny 2` after the restart; numbers carry on) |
| Expired ones say so | `after a gateway restart, an expired card's button and \`approve N\` say so, and its buttons go (#345)` |
| Answered ones say so | `a card answered already says so when pressed again` |

Other: the saved file holds no card text; cards older than a week are forgotten and a broken file is set aside
(`saved cards are forgotten after a week; a broken file is set aside`, injected clock); the earlier #321 tests
still pass (refusals stay silent).

## Risks and open questions

- After a full process restart every pending card is expired by the gateway, so in practice the chat is told
  "no longer waiting" and the bot has to be asked again. Making runs survive restarts is a larger change.
