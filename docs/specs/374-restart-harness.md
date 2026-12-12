# #374 Restart test harness

Issue: #374 · Milestone: Phase 12 · Requirements: FR-RUN-8 · Design: TRD §11 (12-6)

## Goal

Tests can stop a gateway at a chosen point of a `fake` run, start it again on the same data dir, and check the
transcript, so every Phase 12 rule is shown with a real restart instead of hand-written leftovers.

## Scope

- In: `server/test/support/restart.ts` (the harness) and `server/test/restart.test.ts` (restarts mid-text, mid-tool
  and waiting on a card, checked against today's #22 behaviour).
- Out: the routine and bridge restart cases of FR-RUN-8 come with #371 and #372, which add the behaviour they test.
  #369 and #370 extend `restart.test.ts` with the auto-resume and orphaned card cases.

## Design

`RestartHarness` owns a temp data dir. `start()` builds what `main.ts` builds for runs (bot registry, transcript
store, gateway, HTTP server with a token) from what is on disk, so a second `start()` is a new process as far as the
data is concerned. Two ways to stop:

- `crash()`: the server closes and the gateway is dropped without `shutdown()`. Nothing more is written: a killed
  process.
- `quit()`: `gateway.shutdown()`, as the app does when it quits or updates.

`RestartProvider` is the `fake` provider plus two prompts that stop at a point until the run is aborted:
`/hang-text` (a half reply streaming) and `/hang-tool` (a tool step running). `/tool` and `/choice` already wait on
a card. A crash never aborts them, so the old gateway never writes again. A `wire` callback lets a test do what
`main.ts` does after the gateway is built (Phase 12 calls `resumeLeftovers()` there).

In-process rather than a child process: a child would need the keychain, container detection and a port, which make
tests slow and flaky on CI, and the data dir is the only state that crosses a restart.

## Interfaces

Test-only: `RestartHarness`, `RestartProvider`, `until`, `sendAndWait`, `lastOf`.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Restart mid-text | `restart: a crash mid-reply …`, `restart: quitting mid-reply …` |
| Restart mid-tool | `restart: a crash mid-tool leaves no step running` |
| Restart waiting on a card | `restart: a crash while waiting on an approval …` |
| Routine and bridge runs | #371, #372 |

## Risks and open questions

- None.
