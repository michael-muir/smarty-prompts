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

```ts
// server/src/tools/types.ts
interface GatewayTool {
  spec: ToolSpec;                       // name, description, JSON schema
  /** What the call touches, for the policy. */
  reach(input, shape): "workspace" | "outside" | "none";
  summarize(input, workspaceDir): string;
  run(input, ctx: ToolContext): Promise<ToolResult>;   // ctx.signal required
}

// server/src/tools/policy.ts
type PolicyDecision = { allow: true; via: "read-only" | "grant" | "user" | "model" } | { allow: false; reason: string };
interface ApprovalPolicy {
  decide(call: { tool: string; input; summary; reach }, ctx: { req: RunRequest; cb: RunCallbacks }): Promise<PolicyDecision>;
}
```

The default policy:

1. A read-only call inside the workspace is allowed.
2. A call outside the bot's sandbox (local computer, connectors, vault, routines) needs a standing grant (the
   `local/grants.ts` rules) or an approval card (NFR-SEC-2).
3. Anything else asks the user through `requestApproval`, as today.
4. When the bot's approvals are "automatic", the policy calls a model judge. 7-9 fills this in; until then the
   mode behaves as "ask".

The tool groups that ask for approval themselves today (connectors, vault, local, routines) move that step
into the policy, so no call is asked twice. Every tool takes the run's `AbortSignal`, and a stopped run denies
any card still pending.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Built-in tools are gateway tools available to every model (FR-SB-1) | The same tool scenario passes on the built-in loop and on Pi (OpenAI, Anthropic and Gemini through the emulator) |
| Anything outside the sandbox needs a card or a grant (NFR-SEC-2) | Policy unit tests: workspace read allowed; workspace write asks; local, connector, vault and routine calls ask unless a grant matches; a denied call never runs |
| No double approval | One card per call for connector, vault, local and routine tools |
| Stop | A run stopped while a card is pending ends within 2 s, and the tool does not run |
| No regressions | Existing `agent-tools`, `local-tools`, `connectors`, `vault` and `routines` tests pass unchanged or are moved |

## Open owner decisions (carried from #163)

- **Pi as the default for API models, and session migration.** If Pi takes over the `openai`, `xai`,
  `openrouter`, `ollama`, `lmstudio` and `gemini` ids, the built-in loop's saved sessions (`sessions/`) need
  converting to Pi messages (`pi-sessions/`), or those bots start a fresh conversation. This spec works either
  way, because both loops call the same tools and policy.
- **Chat Completions vs Responses API for OpenAI.** This decides how tool results that contain images reach
  OpenAI models. It doesn't change the tool layer itself.

## Risks

- A large move touches many tests. It is done in steps (move, then policy, then remove per-tool approvals),
  each step passing `npm run verify`.
