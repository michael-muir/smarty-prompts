# #369 Start-up auto-resume

Issue: #369 · Milestone: Phase 12 · Requirements: FR-RUN-1, FR-RUN-2, FR-RUN-4 · Design: TRD §11 (12-1)

## Goal

When the gateway starts again after a crash, a quit or an update, the work it cut off carries on by itself, once,
and the chat says so. Tool steps that were running are marked as maybe not finished, and the bot is told to check
them before repeating anything.

## Scope

- In: `closeLeftovers` (running steps become `unknown`), `Gateway.resumeLeftovers()`, the `auto` option of
  `resumeRun` (notice, unknown steps in the prompt), the gateway setting `resumeAfterRestart` with its store and
  route, the call in `main.ts`, the contract changes in `server/src/types.ts`.
- Out: orphaned approval and choice cards (#370; until then they still expire, and their run is auto-resumed like
  any other), routines (#371), bridges (#372), the app's notice, step state and Settings switch (#373).

## Design

- **Leftovers.** `closeLeftovers` keeps every rule except one: a `status` entry still `running` becomes
  `state: "unknown"` instead of `failed`. The run entry gets `cutOff` as before (not for a room's run).
- **Candidates (FR-RUN-1).** `resumeLeftovers()` looks at each bot's log (rooms have their own logs and are never
  looked at) and takes every run entry that is `cutOff`, not `resumed`, not hidden, without `autoResume`, the latest
  of its conversation or thread (`isLatestCutOff`), and not itself a resume the gateway started that was cut off in
  turn (it may be what crashed the gateway). A run the user stopped never has `cutOff`, so it is never a candidate.
- **Once.** Before a resume starts, its cut run is updated with `autoResume: "tried"`. A crash during the resume
  leaves the marker, so the next start doesn't try it again; the manual Resume stays. A resume that fails is
  ignored by `isLatestCutOff`, so the manual Resume stays for it too.
- **Queue.** Candidates are grouped by bot. Up to `AUTO_RESUME_LIMIT` (3) workers take a bot each and resume its
  runs one after another (a bot runs one thing at a time anyway).
- **Resume (FR-RUN-2, FR-RUN-4).** `resumeRun(botId, runId, cardKinds, { auto: true })` writes the notice
  "Picked up after a restart" as the resumed run's first entry (same `runId` and thread). Every resume prompt, auto or
  manual, ends with the cut run's `unknown` steps as `- <tool>: <label>`, says they may or may not have taken effect,
  and tells the bot to check before repeating anything with side effects. The gateway re-runs nothing.
- **When.** `main.ts` calls `resumeLeftovers()` in the server's `listen` callback, after providers, sandboxes, bridges
  and the local computer are set up, unless `resumeAfterRestart` is off. Off restores the pre-Phase-12 behaviour
  (the user's Resume); only the step label changes (`unknown` instead of `failed`, which was never certain).

## Interfaces

- `types.ts`: status `state` adds `"unknown"`; run entry adds `autoResume?: "tried"`; new
  `GatewaySettings { resumeAfterRestart: boolean }`.
- `gateway.ts`: `resumeLeftovers(): Promise<void>`, `resumeRun(..., { auto?: boolean })`, `AUTO_RESUME_NOTICE`,
  `AUTO_RESUME_LIMIT`, `unknownStepsPrompt(steps)`.
- `gateway-settings.ts`: `GatewaySettingsStore` (`<dataDir>/gateway-settings.json`, default `resumeAfterRestart: true`).
- HTTP: `GET /gateway/settings` → `{resumeAfterRestart}`; `PUT /gateway/settings {resumeAfterRestart?}` → 200 the
  settings, 400 with why. Owner and admins only on a team gateway (`isGatewaySetting`).

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Cut-off runs resume on start, once | `auto-resume: a run cut off mid-reply carries on by itself, once, after a notice` |
| A crash during the resume doesn't loop; manual Resume stays | `auto-resume: a resume cut off again isn't tried a second time; …` |
| Runs the user stopped are left alone | `auto-resume: a run the user stopped isn't resumed` |
| One per bot, 3 at once | `auto-resume: one run per bot at a time, at most three at once, …` |
| Notice first | `auto-resume: a run cut off mid-reply …` |
| Unknown steps in the prompt, not re-run | `auto-resume: a step running at the crash is unknown, …` |
| Rooms excluded | rooms keep their own logs (never read here); `rooms.test.ts` checks a room's run isn't `cutOff` |
| Setting | `gateway settings: resumeAfterRestart is on by default, …`; `main.ts` reads it (manual check: start with it off, the cut run keeps its Resume button) |

## Risks and open questions

- A provider whose saved session lost the last turn answers from the original message instead (as manual Resume).
- Auto-resumed runs get no card kinds (no app asked), so a widget or form card falls back to text in that run.
