# #165 UI: model roles and approvals in Settings and the bot panel

Issue: #165 (UI follow-up) · Milestone: Phase 7 · Requirements: P-MOD-2, P-MOD-3, FR-AG-3, FR-AG-4, FR-AG-5 ·
Builds on: `docs/specs/165-model-roles.md` (routes from #203)

## Goal

People choose the models their bots use for each role, and whether a model may answer approvals, without
editing JSON. The gateway's routes already exist; this adds the screens.

## Scope

- In:
  - Settings › Models & keys gets a **Model roles** section for the account:
    - Main model, then fallbacks in order (add, remove, move up and down)
    - Approval model, and "Let the approval model answer approvals" (approvals `automatic`, else `ask`)
    - Computer-use model, used when the main model can't see the screen
    - each model: provider, model and thinking level, from the providers and model lists the page already has
  - The bot panel gets a **Models** override for the open bot: "Use the account's roles" (default) or its own
    main model and fallbacks, approval mode, approval model and computer-use model.
  - Client and IPC: `getModelRoles()`, `setModelRoles({roles?, approvals?})`, and `roles` / `approvals` in
    `BotPatch`, each checked in main like every call.
- Out:
  - Per-routine roles in the routine editor (the route exists; a follow-up).
  - Showing which model answered a turn (the transcript already writes the "took over" notice).

## Design

- **Look:** the existing settings controls (`Section`, `Row`, `Select`, `Switch`, small secondary buttons), as in
  the reference Settings screens; colors, spacing and type from tokens only. A role row reads "Provider · model"
  with a thinking `Select` and its buttons; "Add a fallback" adds a row. Empty roles say "Same as the bot's model".
- **State:** `packages/ui/src/settings/model-roles.ts`, pure: turning rows into `ModelRoles`, moving and removing
  rows, which providers are usable (configured ones), and whether a change can be saved. It's tested on its own.
- **Saving:** each change saves at once (as the other settings do); a 400 from the gateway shows its reason
  under the section and the rows go back to what's saved.
- **Bot panel:** a "Models" row shows "Account roles" or the bot's main model, with Change opening the same role
  editor in a dialog for that bot; "Use the account's roles" clears the override (`roles: null`, `approvals: null`).
- **Review:** the Models page capture gains the new section, captured as a new scene (`settings-model-roles`)
  scrolled to it; the existing `settings-models` scene stays byte-identical by keeping the section below the fold.
  All other desktop captures stay byte-identical.

## Interfaces

- `GatewayClient.getModelRoles(): Promise<{roles: Partial<ModelRoles>; approvals: ApprovalMode}>`
- `GatewayClient.setModelRoles(change: {roles?: Partial<ModelRoles> | null; approvals?: ApprovalMode})`
- `BotPatch` gains `roles?: Partial<ModelRoles> | null` and `approvals?: ApprovalMode | null`.
- IPC calls `getModelRoles`, `setModelRoles` (checked shapes).

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Main + fallbacks, approval, computer-use in Settings | `model-roles.test.ts` (rows to roles, reorder, remove, empty roles); `ipc.test.ts` (checks refuse bad shapes); review scene `settings-model-roles` |
| Approval mode | `model-roles.test.ts`; the switch saves `approvals` |
| Per-bot override | `model-roles.test.ts` (override vs account); `gateway-client.test.ts` (PATCH carries roles/approvals; null clears) against the real gateway |
| Tokens only, desktop captures unchanged | `tokens.test.ts`; manual `cmp` of the 30 existing captures |

## Risks and open questions

- Roles apply only to bots on Pi (API-model bots); CLI bots (Claude Code, Codex, Cursor) ignore them. The section
  says so in one line.
