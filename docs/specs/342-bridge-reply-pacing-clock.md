# #342 Flaky: bridge streamed-reply test (timing) and negative timeout in reply pacing

Issue: #342 · Milestone: Phase 10 · Messaging bridges · Requirements: FR-MSG-5 (fix only)

## Goal

Make the bridge reply pacing never compute a negative wait, and make its tests independent of the runner's speed.

## Root cause

- `ReplyStream.finish()` waited `lastPost + interval - Date.now()` before the final edit with no floor. When the
  last streamed edit was longer ago than the interval, the wait was negative, and Node logged
  `TimeoutNegativeWarning` (it then treats the timer as 1 ms, so behaviour was right but noisy).
- The streaming tests drove the stream with real 10–80 ms `setTimeout` sleeps against a 40 ms edit interval. The
  "working line" assertion needs an edit to land while the tool status is running (a 30 ms window). On a slow,
  loaded runner the timers fire late, the window passes without an edit, and the test fails.

## Design

- `stream.ts` takes an optional `clock: Clock` (`now`, `setTimeout`, `clearTimeout`); `realClock` is the default.
  All pacing goes through it, and the final-edit wait is clamped at 0.
- `backoff.ts` `sleep` clamps its delay at 0 too, for any other caller.
- `bridge-replies.test.ts` uses a `ManualClock` that only moves when the test advances it, and asserts every timer
  it is given is ≥ 0. The streaming tests advance it instead of sleeping, so edit times and gaps are exact.

## Interfaces

`export interface Clock { now(): number; setTimeout(fn: () => void, ms: number): unknown; clearTimeout(h: unknown): void }`,
`export const realClock: Clock`, `StreamOptions.clock?: Clock`.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| The pacing delay is never negative | `ManualClock.setTimeout` asserts `ms >= 0`; the "longer than the limit" test finishes 60 ms after a post with a 40 ms interval |
| The streamed-reply test doesn't depend on wall-clock timing | the four streaming tests in `bridge-replies.test.ts` run on `ManualClock`; 100 looped runs pass |

Other bridge tests: `bridge-approvals.test.ts` only uses short real sleeps to show that nothing happens (a refusal
stays pending), which can't fail from a slow runner; it polls with `waitFor` otherwise. Left as is.

## Risks and open questions

- None.
