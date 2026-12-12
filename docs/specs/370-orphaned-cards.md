# #370 Orphaned approval and choice cards

Issue: #370 · Milestone: Phase 12 · Requirements: FR-RUN-3 · Design: TRD §11 (12-2)

## Goal

A question the bot asked right before a restart can still be answered afterwards, from any route, and the answer
carries the work on.

## Scope

- In: `closeLeftovers` (pending approval/choice of a bot's run stay pending, `orphaned: true`), `answerApproval` and
  `answerChoice` (an orphaned card's answer is stored and resumes the run), start-up resume skipping runs waiting on
  such a card, expiry after 7 days (on start and hourly), the `orphaned` flag in `types.ts`.
- Out: widget, form and secret cards (`card` entries) still expire on start; rooms still expire their cards; the app
  shows an orphaned card as a normal pending card already (#373 owns any extra UI).

## Design

- **Start.** A pending `approval` or `choice` without a `speaker` (not a room) gets `orphaned: true` and stays
  `pending`. One already orphaned is left as it is. Everything else is as in #369.
- **Answer (any route).** HTTP, bridges and push all call `Gateway.answerApproval` / `answerChoice`. For an orphaned
  card there is no waiter, so the gateway calls `resumeRun(botId, card.runId, [], { answered })`. In the resume's
  `record` step (after every check passed and the bot is claimed) the card gets its answer (`approved`/`denied` with
  reason, or `answered` with the answer), and the run's other orphaned cards expire. The prompt is the usual resume
  prompt plus what was asked and what the person answered (`orphanAnswerPrompt`). An approval is not executed by the
  gateway: the bot is told it was approved and runs it again if still needed.
- **Can't resume.** Bot busy: the answer is refused ("not waiting"), the card stays, the user can answer later. Run
  superseded (a newer run, a fresh start): the card expires and the answer is refused.
- **Manual Resume** of a run with orphaned cards expires them: the resumed run asks again if it needs to.
- **Start-up resume** skips a cut run that has any orphaned card (pending: the answer resumes it; expired: it waited
  a week, so it's left to the user's Resume).
- **Expiry.** `expireOrphans(maxAgeMs = 7 days)` runs at the start of `resumeLeftovers()` and hourly from `main.ts`
  (an unref'd timer, cleared on shutdown). With `resumeAfterRestart` off, `main.ts` calls `expireOrphans(0)` on
  start, which restores the pre-Phase-12 behaviour.

## Interfaces

- `types.ts`: `approval` and `choice` entries add `orphaned?: true`.
- `gateway.ts`: `expireOrphans(maxAgeMs?, now?)`, `ORPHAN_TTL_MS`, `orphanAnswerPrompt(card)`; `resumeRun` options
  add `answered?: { cardId, body }`. `answerApproval` / `answerChoice` keep their signatures and results.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Pending approval/choice of a cut run stay pending, orphaned | `orphaned: an approval left by a crash stays pending, …`, `choices.test.ts` leftovers test |
| Answering through any route stores it and resumes with the answer | `orphaned: approving over HTTP …`, `… a denial through the gateway (as a bridge or push answer) …`, `… answering a choice …` |
| Auto-resume skips runs waiting on such a card | `orphaned: an approval left by a crash stays pending, and start-up resume leaves its run alone` |
| Other card kinds still expire | `orphaned: other card kinds still expire on start` |
| 7-day expiry | `orphaned: a card not answered in 7 days expires, …` |
| Hourly expiry | `main.ts` timer (manual check: code review; the function is the one tested above) |

Other: superseded run (`… a card whose run was superseded expires when answered`), manual Resume
(`… a manual Resume expires the run's orphaned cards`).

## Risks and open questions

- An approved command is run by the bot again after the resume, which asks for approval a second time unless a
  standing grant covers it. Carrying a one-time grant across the restart would avoid that; left for the owner.
