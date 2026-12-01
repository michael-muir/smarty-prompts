# #163 7-7 Pi provider and model connections

Issue: #163 · Milestone: Phase 7 · Requirements: P-MOD-1, FR-AG-1, FR-AG-2, FR-AG-8 · Design: TRD §2.4

## Goal

API-backed models run on Pi's agent loop through one provider, `providers/pi.ts`, which emits only
`ProviderEvent`s, so the gateway, transcript and contract tests stay as they are. Model connections describe
where a model lives, which key it uses (by reference) and what each model can do.

## Scope

- In: `PiProvider` (an `AgentProvider`); `ModelConnection` and `ModelCapabilities` types; turning a connection
  and model id into a Pi model; discovering a connection's models from its list endpoint; validating a
  connection from untrusted input; contract tests against the model emulator (#162) for OpenAI, Anthropic and
  Gemini wire formats.
- Out, for follow-ups:
  - Registering Pi in the provider registry and making it the default for API models (TRD §4 step 3). This
    replaces the built-in loop for `openai`, `xai`, `openrouter`, `ollama`, `lmstudio` and `gemini` and
    migrates their saved sessions, so it lands as its own change after the owner approves this one.
  - Storing connections, resolving `keyRef` in the keychain, HTTP routes and the Settings UI for connections.
  - Model roles, fallbacks and the computer-use hand-off (7-9); the gateway tool layer (7-8); pause/resume
    checkpoints across approvals (FR-AG-6).

## Design

### Dependencies

| Package | Version | Why |
| --- | --- | --- |
| `@mariozechner/pi-ai` | 0.73.1 (latest, 2026-05-07) | Pi's model layer: one streaming interface over OpenAI, Anthropic, Google and any OpenAI-compatible server, with a model catalog (capabilities, context windows, prices) |
| `@mariozechner/pi-agent-core` | 0.73.1 | Pi's tool-calling agent loop (TRD §2.4) |

Both MIT. `pi-ai` brings the vendor SDKs (OpenAI, Anthropic, Google GenAI, Mistral, AWS Bedrock) with it, about
450 packages in the server's tree; only the three APIs above are used.

### Provider

`PiProvider` takes an `id` (so it can stand in for an existing API provider id), a `SessionStore` of Pi
messages (`<dataDir>/pi-sessions/`), and `target(req)`, which picks the connection, model and key for a run or
returns a short reason it can't.

A run:

1. Loads the session (or the prefix up to `resumeAt`, into a new session), emits `session`.
2. Resolves the target. A hosted connection without a key fails here. A local OpenAI-compatible server gets a
   placeholder key. The key is always passed in, so Pi never reads keys from the environment.
3. Wraps the run's tools (`offeredTools`) as Pi tools. Each tool runs through `runToolCall`, now shared with the
   built-in loop: status events, approval cards for anything not read-only, secrets redacted from the result.
4. Runs `runAgentLoop` with the run's `AbortSignal` and sequential tool execution, and maps Pi events:
   `text_delta` → `text_delta`, `text_end` → `text`, assistant `message_end` → `usage` (tokens, and cost when
   Pi's catalog prices the model). An assistant message with `stopReason: "error"` fails the run with its
   message.
5. Saves the history (Pi skips failed and stopped model turns when it sends it again) and emits `checkpoint`
   with the message count.

Stop aborts the signal; open text blocks are closed with their text and the run ends `interrupted` (FR-AG-8).

### Connections

```ts
type ConnectionKind = "anthropic" | "openai" | "google" | "openai-compatible";
interface ModelCapabilities { images: boolean; thinking: boolean; contextLimit: number }
interface ConnectionModel { id: string; capabilities: ModelCapabilities }
interface ModelConnection { id: string; kind: ConnectionKind; baseUrl?: string; keyRef?: string; models: ConnectionModel[] }
```

`keyRef` names a keychain entry, never a key; it is optional for local servers. `baseUrl` defaults to the
kind's public API and is required for `openai-compatible`. Capabilities come from the connection, else Pi's
catalog, else `{ images: false, thinking: false, contextLimit: 128000 }`. `discoverModels` reads `GET /models`
(OpenAI-style), `GET /v1/models` (Anthropic) or `GET /models` (Gemini) with the right auth header.

`openai` uses Chat Completions (what every OpenAI-compatible server speaks and the emulator covers); moving
OpenAI's own models to the Responses API is a later choice.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| `providers/pi.ts` implements `AgentProvider` and passes the provider contract tests against the emulator | `pi (openai)`, `pi (anthropic)`, `pi (google)` contract suites |
| Emits only `ProviderEvent`s; tools and approvals through the gateway (FR-AG-1) | contract suites (approval before tool end, denied tool) and `pi: a tool result reaches the model without the bot's secrets, and the history carries over` |
| Model connections with `keyRef` and per-model capabilities (FR-AG-2) | `connections: capabilities come from the connection, then Pi's catalog, then defaults`, `connections: parseConnection ...` |
| Models discovered where the provider lists them (FR-AG-2) | `connections: models are discovered from each kind's list endpoint` |
| Every model call takes an `AbortSignal`; Stop ends the turn within 2 s (FR-AG-8) | contract: "a run aborted mid-stream / while an approval is pending ends as interrupted within 2000 ms" |
| Errors reach the user without secrets | `pi: an API error fails the run with the API's message and no key`, `pi: a hosted connection without a key fails before calling the model` |

## Risks and open questions

- Registering Pi as the default for API models changes every API bot's runtime and its saved sessions: owner
  call, next change.
- `pi-ai` is large (vendor SDKs, Bedrock). If install size matters, a slimmer import path can be asked upstream.

## Follow-up: Pi as the default for API models

The owner decided on 2026-12-01: Pi is the default runtime for API-model bots, and their saved sessions are
migrated. OpenAI uses Chat Completions for now; the Responses API is still an open question.

- `providers/pi-presets.ts`: `piPreset()` registers `openai`, `xai`, `openrouter`, `ollama`, `lmstudio` and
  `gemini` on `PiProvider`. Settings behave as before: `info()` (configured, local) and `listModels()` come from
  the existing presets, and keys and base URLs come from the same places (keychain, then env), so the Settings
  routes and the Test button are unchanged.
- Model choice and errors are the same as before:
  - the bot's model, else `<PREFIX>_MODEL`, else, for a local server, the first model it lists;
  - "Choose a model for this bot." / "Add an API key in Settings, or set OPENAI_API_KEY (or switch this bot to
    another provider)."
- Kinds:
  - `openai` is the `openai` kind (Chat Completions);
  - `xai`, `openrouter`, `ollama` and `lmstudio` are `openai-compatible`;
  - `gemini` is `google`.
- Session migration happens lazily. When a bot continues a session that only the built-in loop saved
  (`sessions/<id>.json`), `fromChatMessages()` converts it one message to one message, saves it under
  `pi-sessions/`, and leaves the old file in place. Checkpoints are message counts, so old checkpoints still
  point at the same place. Gemini thought signatures are dropped: Pi sends those turns as plain history.

| Check | Shown by |
| --- | --- |
| Registry runs API bots on Pi | `pi presets: a local server runs on Pi with its first listed model`, `pi presets: Gemini runs on Pi over the Gemini API` |
| Same key and model messages | `pi presets: hosted presets need a key and a model, with the same messages as before` |
| Saved sessions migrated, checkpoints kept | `pi presets: a conversation saved by the built-in loop continues on Pi`, `pi presets: conversion keeps one message per message` |