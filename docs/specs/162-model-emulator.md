# #162 7-6 Model emulator

Issue: #162 · Milestone: Phase 7 · Requirements: VR-1, VR-2, VR-3, P-QA-2 · Design: TRD §3

## Goal

An offline, deterministic stand-in for hosted model APIs, so the agent loop (and the Pi provider, #163) can be
tested on every pull request with streaming, tool calls, images and errors, and without keys.

## Scope

- In: one local HTTP server that speaks three wire formats: OpenAI Chat Completions, Anthropic Messages and
  Gemini `streamGenerateContent` (SSE). Model listing for each. Scripted turns (text, thinking, tool calls),
  scripted errors (HTTP status with each API's error body, or a stream cut short), images in requests, fixture
  replay from JSON files, recorded requests for assertions, and a drift test per protocol against a recorded
  exchange kept as a fixture.
- Out: non-streaming responses (nothing we run uses them); OpenAI Responses API; moving the emulator to
  `packages/emulators` (done when the workspace packages land, TRD §4); a recorder that captures fresh real
  exchanges with live keys (needs the owner's keys, see Risks).

## Design

Location: `server/test/emulators/model/` (test-only code, never shipped).

- `script.ts`: the protocol-neutral pieces. A request is parsed into an `EmulatorRequest` (protocol, model,
  system text, messages with text, image count, tool calls and tool results, tool names). A reply is a `Turn`.
  A `Script` is either a list of turns, used in order, or a function of the request.
- `openai.ts`, `anthropic.ts`, `gemini.ts`: per protocol, `parse(body)` → `EmulatorRequest`,
  `stream(turn, model, ids)` → SSE event strings, and `errorBody(error)` → that API's error JSON.
- `server.ts`: `ModelEmulator`. Routes:

  | Route | Protocol |
  | --- | --- |
  | `POST /v1/chat/completions` | OpenAI |
  | `POST /v1/messages` | Anthropic |
  | `POST /v1beta/models/{model}:streamGenerateContent` | Gemini |
  | `GET /v1/models` | OpenAI, or Anthropic when an `anthropic-version` header is sent |
  | `GET /v1beta/models` | Gemini |

  Anything else is a 404. When the script has no turn left the emulator answers 500 with "no scripted turn
  left", so a test that makes an unexpected call fails loudly.
- `fixtures.ts` + `fixtures/*.json`: replay fixtures (`{ "turns": Turn[] }`) and recorded exchanges
  (`fixtures/recorded/<protocol>.json`: the request body and the raw SSE body).

Determinism: ids come from per-emulator counters (`chatcmpl-emu-1`, `msg_emu_1`, `call_emu_1`), timestamps are
0, text is split into word-sized deltas and tool arguments into two pieces. Delays are opt-in per turn.

When the client disconnects (Stop), the emulator stops writing and counts the request as aborted, so tests can
check that a stop really closed the connection.

## Interfaces

```ts
type Protocol = "openai" | "anthropic" | "gemini";
interface Turn {
  text?: string;
  thinking?: string;
  toolCalls?: { id?: string; name: string; args: Record<string, unknown> }[];
  error?: { status: number; message: string };   // replied instead of a stream
  delayMs?: number;                               // between SSE events
  cutAfter?: number;                              // close the stream after this many events
  usage?: { input: number; output: number };
}
type Script = Turn[] | ((req: EmulatorRequest, index: number) => Turn);
class ModelEmulator {
  constructor(script: Script, options?: { models?: string[] });
  start(): Promise<string>;           // base URL, e.g. http://127.0.0.1:port
  stop(): Promise<void>;
  setScript(script: Script): void;
  readonly requests: EmulatorRequest[];
  readonly aborted: number;
}
function loadFixture(name: string): Turn[];
```

## Test plan

| Acceptance criterion (from the issue) | Shown by |
| --- | --- |
| OpenAI-, Anthropic- and Gemini-compatible streaming | `model emulator: <protocol> streams text` |
| Tool calls | `model emulator: <protocol> streams a tool call and reads the tool result back` |
| Images | `model emulator: <protocol> counts images in the request` |
| Scripted errors | `model emulator: <protocol> replies a scripted error in the API's shape`, `... cuts a stream short` |
| Replays fixtures | `model emulator: replays a fixture file` |
| Deterministic, offline | `model emulator: the same script gives byte-identical streams`; binds to 127.0.0.1 only |
| Drift test | `model emulator drift: <protocol> matches the recorded exchange` |

The drift test parses the recorded SSE body, rebuilds the same turn from it (text, thinking, tool calls), lets
the emulator stream that turn, and checks that the emulator's event types come in the same order and that every
field path the emulator writes also appears in the recording for that event type. It also parses the recorded
request with the emulator's parser. When fixtures are refreshed from a real API and the format has moved, this
test fails.

## Risks and open questions

- The recorded exchanges in `fixtures/recorded/` are transcribed from each vendor's published streaming
  examples, not captured from a live call, because capturing needs paid keys (PROCESS.md escalation). The owner
  can replace them with real captures; the drift test is written so that a real capture drops in unchanged.
