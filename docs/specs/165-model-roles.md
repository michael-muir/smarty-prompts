# #165 7-9 Model roles: fallbacks, approval model, computer-use hand-off

Issue: #165 · Milestone: Phase 7 · Requirements: P-MOD-2, P-MOD-3, FR-AG-3, FR-AG-4, FR-AG-5, FR-AG-6 ·
Design: TRD §2.4 · Carries over: the live check from closed #81

Depends on: #162 (PR #181), #163 (PR #183) and #164 (the approval policy). Code starts after these merge.

## Goal

A bot runs on a main model with fallbacks. An approval model can decide approvals when they are set to
automatic. A model that can see the screen does screen work for a main model that can't. A paused turn resumes
exactly where it stopped.

## Scope

- In:
  - `ModelRoles`, set for the account and overridable per bot and per routine.
  - Fallback on retryable errors.
  - The approval model, behind #164's policy.
  - The `enter_computer_mode` hand-off.
  - Pause and resume checkpoints.
  - A thinking level per bot and per routine.
  - The live check (below).
- Out:
  - Settings UI for roles beyond a model picker per role (a UI follow-up).
  - The screen tools themselves (7-11).

## Design

```ts
interface ModelRef { connectionId: string; model: string; thinking?: "off" | "low" | "medium" | "high" }
interface ModelRoles { main: ModelRef[]; approval?: ModelRef; computerUse?: ModelRef[] }
```

### Roles

Roles are stored with the account settings. A bot's or routine's `roles` field overrides any part of them. The
roles actually used are pinned on the run.

### Fallbacks (FR-AG-3)

The Pi provider's `target()` returns the ordered `main` list. Pi signals a model failure as a turn whose
`stopReason` is `"error"`. When that failure is retryable, the turn retries once on the next model:

- HTTP 429 and 5xx
- timeouts
- context overflow (Pi's `isContextOverflow`)

The provider emits a notice, and the gateway writes it as "Switched to <model>". Other errors fail the run as
today. Tool calls that already ran are not repeated.

### Approval model (FR-AG-4)

When a bot's approvals are "automatic", #164's policy asks the approval model for a strict JSON answer,
`{ "decision": "allow" | "ask", "reason": string }`. It sees:

- the tool name
- the summary
- the input, with secrets redacted

It never sees secret values. Anything else it answers, and any error, counts as "ask". The model can never deny
silently: "ask" shows the user the usual card.

### Computer-use hand-off (FR-AG-5)

If `main` lacks the `images` capability, the screen tools are replaced by `enter_computer_mode { goal }`. That
tool runs a nested Pi loop on the `computerUse` model with the screen tools and the same policy, and returns its
final summary to the main model. Stop aborts the nested loop too.

### Pause and resume (FR-AG-6)

Before waiting on an approval, a question card, a takeover or a secret, the loop stores a checkpoint with the
run:

- the system prompt
- the message prefix
- the pending call id
- the pinned models

Resume appends the result under the original call id and continues on the same models. Completed tool calls are
never re-run.

## Live check (carried over from #81)

`server/test/live/pi.live.ts`, run only by `npm --prefix server run test:live`. The result is "not run" when no
key is set.

- A Pi turn against OpenAI with a funded key saved for the connection: the `write_file` approval card appears,
  the file is created, and the run finishes. The model is `LIVE_MODEL`, default `gpt-5.4-mini` (as in #81).
- The same turn against a local OpenAI-compatible server (Ollama or LM Studio).
- The results are recorded in this spec and in `docs/specs/3-openai-compatible.md`, which closes #81's task.

This needs the owner's funded OpenAI key, and the owner runs it.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| FR-AG-3 fallback on 429/5xx/timeout/overflow, transcript notes the switch | Emulator scripts: main fails 429 then the fallback answers; a 400 does not fall back; a cut stream (timeout) falls back |
| FR-AG-4 approval model, no secrets | Emulator approval model answers allow, ask and garbage; the recorded request contains no secret values |
| FR-AG-5 computer-use hand-off | A main model without images gets `enter_computer_mode`; the nested loop runs on the computer-use model (emulator); its summary returns; Stop aborts both |
| FR-AG-6 pause/resume | A run paused on an approval and resumed keeps the same models and the same call id, and doesn't re-run earlier tools |
| P-MOD-3 per bot / per routine model and thinking | Overrides resolve over the account roles; the thinking level reaches the request |
| #81 live check | Manual: `test:live` against OpenAI and a local model, results written in the spec |

## Open owner decisions

- **Pi as the default for API models, and session migration** (from #163). Roles only apply to bots running on
  Pi. If Pi doesn't become the default, roles are limited to bots that use a model connection.
- **Chat Completions vs Responses API for OpenAI** (from #163). The computer-use model needs image tool results,
  and the live check runs on whichever API is chosen.
- **Account-level default roles.** Which models are the main, approval and computer-use defaults for a new
  account, if any.
- **Funded key for the live check** (#81). It costs money, so the owner runs it.

## As built (first part), and the owner's answers

Owner, 2026-12-01: Pi is the default runtime for API-model bots, and their sessions are migrated (#197).
OpenAI uses Chat Completions for now; the Responses API is still open.

This PR has:

- **Types:**
  - `ModelRef {provider, model, thinking?}`, `ModelRoles`, `ApprovalMode`;
  - `Bot.roles`, `Bot.approvals`, `Routine.roles`;
  - `RunRequest.roles` and `RunRequest.approvals`;
  - a `notice` `ProviderEvent`, which the gateway writes as a transcript notice.
  - A role names a provider id, because every API provider is a Pi preset; named connections come with the
    connection store.
- **Fallbacks (FR-AG-3):**
  - `agent/roles.ts` `fallbackStream`. A model that fails before it has said anything is retried once on the
    next main model, when the failure is one of: 429, 5xx, rate limit, overloaded, a timeout or connection
    error, or context overflow.
  - The provider emits a notice: "<model> couldn't answer, so <model> took over."
  - A 400 does not fall back. Once a model's answer has started, that answer stands.
- **Approval model (FR-AG-4):**
  - `modelJudge` is plugged into #164's policy when `approvals: "automatic"` and an approval role is set.
  - It gets the tool, the summary and the input as JSON, with the bot's secrets cut out.
  - Only an explicit `{"decision":"allow"}` allows. Anything else, or an error, shows the user's card.
- **Computer-use hand-off (FR-AG-5):**
  - Tools can be marked `screen: true`.
  - For a main model without `images`, they are replaced by `enter_computer_mode {goal}`. That tool runs a
    nested Pi loop on the computer-use model, with only the screen tools and the same policy and signal, and
    returns that model's summary.
  - No real screen tools exist until 7-11; the test uses a stand-in.
- **Thinking level:** `ModelRef.thinking`. A model that can reason defaults to medium, and "off" turns thinking
  off.
- **Role resolution:** `roleTargets` and `mergeRoles`:
  - the roles' first main model (or the bot's own model) runs first;
  - the rest of the main models are fallbacks;
  - unusable optional roles are skipped and logged.
- **Live check (#81):** `test/live/providers.live.ts` now covers Pi, because the API providers run on Pi.
  `LIVE_PROVIDER=openai` defaults to `gpt-5.4-mini`, and the test reports "not run" without a key. It needs the
  owner's funded key.

Not in this PR (next parts):

- Pause/resume checkpoints that survive a restart (FR-AG-6).
- Account-level roles and their storage.
- HTTP and Settings for roles and approval mode.
- Passing a routine's roles through its runs. `mergeRoles` is ready for these.

| Check | Shown by |
| --- | --- |
| FR-AG-3 | `roles: a retryable failure falls back ...`, `roles: a server error and a dropped connection fall back too; a bad request doesn't` |
| FR-AG-4 | `roles: with automatic approvals, the approval model can allow a call without a card` |
| FR-AG-5 | `roles: a main model without images hands screen work to the computer-use model` |
| Settings merge, verdict parsing | `roles: settings merge field by field, and the judge only allows an explicit allow` |
## As built (part 2, server only)

- **Restart-safe pauses (FR-AG-6):**
  - Before any wait on the user (an approval card, a question card or another card), the Pi provider saves the
    conversation so far and emits a checkpoint.
  - It also writes `pi-sessions/<id>.pause.json`: the waiting call's id and the pinned models (connection,
    model, thinking). Keys are never written; they are read again on resume.
  - The note is cleared when the wait ends. It stays when the run is stopped mid-wait, which covers a crash and
    the app quitting.
  - When the gateway resumes a cut-off run (#22), it sets `RunRequest.resuming`. The provider then:
    - runs on the pinned models, with today's keys matched by connection;
    - answers the waiting call under its own id ("didn't run, ask again if still needed");
    - answers any later calls in that turn as not run.
  - Nothing that already ran is repeated. A normal next message ignores and clears the note.
  - "Takeover" waits arrive with 7-11 and use the same hook.
- **Account roles:** `agent/roles-store.ts` keeps `RolesStore` in `<dataDir>/model-roles.json`, holding
  `{roles, approvals}`. `parseRoles` validates input: known provider ids, model names, thinking off/low/medium/high,
  up to 8 models per list.
- **Merging:** `Gateway.rolesFor` merges roles account < bot < routine. The approval mode is the bot's, else the
  account's.
- **Routes** (also under `/api/v1`):
  - `GET /models/roles` and `PUT /models/roles {roles?, approvals?}`;
  - `PATCH /bots/:id` accepts `roles` and `approvals` (null clears them);
  - `PATCH /bots/:id/routines/:rid` accepts `roles`.
  - A bot's own routine tools can't set roles.
- **Out:** the Settings UI for roles and approval mode (later, after the responsive UI work).

| Check | Shown by |
| --- | --- |
| FR-AG-6 | `pause: a run cut off at an approval resumes on its pinned model, answering the waiting call by its id` |
| Account roles, routes, merge, routine roles | `roles routes: account roles and a bot's roles merge into runs, with a routine's on top` |
| Input validation | `roles input: valid roles parse, bad ones say why` |