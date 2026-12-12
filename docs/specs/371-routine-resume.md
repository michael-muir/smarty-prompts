# #371 Routine runs across a restart

Issue: #371 · Milestone: Phase 12 · Requirements: FR-RUN-5, FR-RUN-8 · Design: TRD §11 (12-3)

## Goal

A routine's run cut off by a restart carries on through the start-up auto-resume (#369), is not run a second time
as missed, and the routine's history says it was picked up and how it ended.

## Scope

- In: `Gateway.runRoutine` waiting for a bot's pending auto-resumes, `resumeRun` recording the resume in the
  routine's history, the outcome of every routine run in its history, `RoutineEvent` fields in `types.ts`, the
  history line in `packages/ui`, a restart-harness test.
- Out: bridges (#372), the app's notice and Settings switch (#373).

## Design

- **Not re-run as missed.** The scheduler marks a time due when the run starts, so the cut run's time never fires
  again. What could still go wrong is a later time missed while the app was closed: the scheduler would start it
  before the auto-resume reached the bot, superseding the cut run (only the latest can be resumed). So while
  `resumeLeftovers()` has runs queued for a bot, `runRoutine` answers busy ("picking up work a restart cut off"),
  and the scheduler (and webhook, email trigger) tries at its next check, once the resume is done. The scheduler
  itself needs no change beyond its comment: busy already means "try again, don't mark due".
- **History.** `resumeRun` (auto or manual) looks at the cut run's `user_message`; when it has a `routine` mark, the
  resumed run is a routine run (`fromRoutine`, so push says routine result) and `RoutineStore.markResumed` adds a
  `resumed` event: the cut event's trigger and email, the new run id, `resumes` the cut run id. The routine's
  `lastRun` becomes the resumed run.
- **Outcome.** When a routine run ends, `RoutineStore.markOutcome(runId, status)` sets `outcome` on its event. A
  run cut off by quitting gets none (its `resumed` event follows); a crash writes nothing anyway. So the history
  reads: the cut run, then "picked up after a restart" with the resumed run's outcome.
- **UI.** `historyLines` adds "· picked up after a restart" and "· failed" / "· stopped".

## Interfaces

- `types.ts`: `RoutineEvent` adds `resumed?: true`, `resumes?: string`, `outcome?: RunOutcome["status"]`.
- `routines/store.ts`: `markResumed(id, {at, runId, resumes}): boolean`, `markOutcome(runId, outcome)`.
- `gateway.ts`: no new public methods; `runRoutine` throws `BotBusyError` while the bot has queued auto-resumes.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| A cut routine run is resumed, not re-queued as missed | `restart: a routine's run cut off by a crash is resumed, not re-run as missed, …` (restart harness) |
| History gets `resumed`, then the resumed run's outcome | same test |
| Outcome of an ordinary routine run | `restart: a routine run that ends by itself records its outcome` |
| History line | `routine history: a run picked up after a restart says so, …` (packages/ui) |

## Risks and open questions

- None.
