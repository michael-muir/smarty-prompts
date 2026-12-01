# #164 7-8 Gateway tool layer and approval policy

Issue: #164 · Milestone: Phase 7 · Requirements: FR-SB-1, NFR-SEC-2 · Design: TRD §2.5

Depends on: #162 (model emulator, PR #181) and #163 (Pi provider, PR #183). Code starts after both merge.

## Goal

Every built-in tool becomes a gateway tool in `server/src/tools/` that any model can use. Each call goes through
one approval policy, so the rules are the same whichever loop or model runs the bot.

## Scope

- In:
  - Move the tools out of `server/src/agent/tools.ts` into `server/src/tools/`, one module per group:
    - `shell.ts` (`run`)
    - `files.ts` (`read_file`, `write_file`, `edit_file`, `list_files`, `search_files`)
    - `ask.ts` (`ask_user`, `show_card`)
    - `secrets.ts` (`request_secret`)
    - `vault.ts` (`use_vault_item`)
    - `hand_off.ts` (room and peer tools)
    - `routines.ts`
    - `connectors.ts`
    - `local.ts`
  - One `ApprovalPolicy` that every call goes through before it runs. Today each tool decides for itself
    (`readOnly`, plus approvals inside connector, vault, local and routine tools).
  - `runToolCall` (shared by the built-in loop and Pi since #163) calls the policy instead of checking
    `readOnly` itself.
- Out:
  - Browser and screen tools: 7-13 and 7-11.
  - The "automatic" mode where the approval model decides: 7-9 (#165). This spec only leaves a slot for it.
  - Provider-specific shims for the CLI providers (`claude-cards.ts`, `claude-sandbox.ts`): these stay as they
    are (TRD §2.5).

## Design

As built (this replaces the first draft, which had a `reach()` field and moved every card into the policy):

```ts
// server/src/tools/types.ts
type ToolApproval = "none" | "ask" | "self";
interface Tool {
  spec: ToolSpec;
  approval: ToolApproval;   // replaces readOnly
  summarize(input, workspaceDir): string;
  run(input, ctx: ToolContext): Promise<ToolResult>;   // ctx.signal
  // available / specFor / noteFor / promptNote as before
}

// server/src/tools/policy.ts
type PolicyDecision = { allow: true; via: "read-only" | "tool" | "user" | "model" } | { allow: false; reason: string };
type ApprovalJudge = (call: ApprovalRequest, signal: AbortSignal) => Promise<"allow" | "ask">;
interface ApprovalPolicy { decide(tool, call, req, cb): Promise<PolicyDecision> }
function defaultPolicy(judge?: ApprovalJudge): ApprovalPolicy;
```

`runToolCall` (shared by the built-in loop and Pi) calls `policy.decide` before running any tool. The default
policy works like this:

1. `none` (read, list and search inside the workspace; `ask_user`, `show_card`, `request_secret`; peers and
   hand-off): runs.
2. `self` (the user's computer, connectors, vault, routines): runs, because the tool's own subsystem applies the
   user's standing grants and rules, or shows its own card. That card says what will happen in that domain (the
   app, the vault item, the routine), which a generic card can't. Every call outside the bot's sandbox still meets
   a grant or a card (NFR-SEC-2), and never two.
3. `ask` (writing, editing, the shell): the judge decides first, if there is one (#165). "allow" runs the call;
   "ask", or any judge failure, shows the user's card.

Every tool runs with the run's `AbortSignal`; a run stopped while a card is pending ends, and the tool never
runs.

Modules: `types.ts`, `files.ts`, `shell.ts`, `ask.ts`, `secrets.ts`, `local.ts`, `hand_off.ts`, `routines.ts`,
`connectors.ts`, `vault.ts`, `policy.ts`, `index.ts` (`defaultTools()` and re-exports). `agent/tools.ts` is gone.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Built-in tools are gateway tools available to every model (FR-SB-1) | Both loops call `runToolCall`; the provider contract suites pass for the built-in loop and for Pi (OpenAI, Anthropic and Gemini through the emulator) |
| Anything outside the sandbox needs a card or a grant (NFR-SEC-2) | `tool layer: tools acting outside the sandbox approve through their own cards`, plus the existing `local-tools`, `connectors`, `vault` and `routines` tests |
| Policy | `policy: read-only and self-approving tools run without the policy's card`, `policy: other tools ask the user ...`, `policy: a judge can allow ...` |
| A denied call never runs; Stop during a card | `agent-loop` tests and the contract interrupt tests |
| No regressions | the whole server suite passes |

## Owner decisions (answered)

- **Pi is the default runtime for API-model bots** (`openai`, `xai`, `openrouter`, `ollama`, `lmstudio`,
  `gemini`), with their saved sessions migrated. That change is separate; the tool layer is the same under both
  loops.
- **OpenAI uses Chat Completions for now.** Moving to the Responses API is still an open question.