# #373 App: restart notices, unknown steps, resume setting

Issue: #373 · Milestone: Phase 12 · Requirements: FR-RUN-2, FR-RUN-4, FR-RUN-7 · Design: TRD §11 (12-5)

## Goal

The app shows what the gateway does after a restart (#369, #370): the run that carried on by itself, the tool
steps that may not have finished, and the cards asked before the restart, and lets the owner turn auto-resume off.

## Scope

- In: the "Picked up after a restart" notice, the `unknown` step state, the hint on orphaned approval and choice
  cards, the Settings › General switch with its client call, contract, IPC check and review scenes.
- Out: anything on the gateway (done in #369, #370), routines (#371), bridges (#372). Web and mobile shells use the
  same UI package and client, so they get the same rendering and switch without changes of their own.

## Design

- **Notice (FR-RUN-2).** The gateway writes a plain `notice` entry; it already renders as a centred notice like
  "Switched to Ollama". A test pins that it sits in the centre.
- **Unknown step (FR-RUN-4).** `stepNote(state)` in `chat/rows.ts` returns "May not have finished" for `unknown`.
  `StatusLine` shows it after the label with a question-mark icon in a new caution colour token
  (`--color-caution-text`, dark and light values), not the failed red, because the step may well have worked.
- **Orphaned cards.** They are ordinary pending cards, answered through the same `answerApproval` /
  `answerChoice` calls; the gateway resumes the run (#370). `orphanHint(body)` adds a small "From before the
  restart" line under the prompt while the card is pending.
- **Setting (FR-RUN-7).** `GatewayClient.gatewaySettings()` / `setGatewaySettings(change)` call
  `GET/PUT /gateway/settings`; they are named calls in `contracts/gateway-calls.ts` and `client/calls.ts`, and
  `app/src/shared/ipc.ts` checks their arguments (only a boolean `resumeAfterRestart`). Settings › General ›
  System shows "Resume work after a restart". `canChangeGateway(team)` decides whether it is editable: on a gateway
  without accounts yes, on a team only for the owner and admins; members see it read-only with a line saying who
  can change it (the gateway refuses them anyway). The row is hidden if the gateway can't be read (an older
  gateway without the route).

## Interfaces

- `GatewayClient.gatewaySettings(): Promise<GatewaySettings>`, `setGatewaySettings(change: Partial<GatewaySettings>)`.
- Gateway calls `gatewaySettings` and `setGatewaySettings`.
- `rows.ts`: `stepNote(state)`, `orphanHint(body)`. `settings-state.ts`: `canChangeGateway(team)`.
- Token `--color-caution-text`.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| The notice renders like other notices | `rows (#373): the restart notice sits in the center; …`; review scene `chat-restart` |
| `unknown` shows "May not have finished", not failed red | `rows (#373): an unknown step says it may not have finished; …`; scene `chat-restart` (dark and light) |
| Orphaned cards render as pending cards with a hint; answering works | `rows (#373): a pending card from before a restart says so; …`; scene `chat-orphaned-card`; answering uses the existing card calls (gateway side tested in #370) |
| Settings switch bound to /gateway/settings | `ipc: gateway settings (#373) are checked for shape`; scene `settings-general` |
| Read-only for non-admins on a team | `settings (#373): the resume switch is editable without accounts and for owners and admins, not members` |
| Keyboard, focus, reduced motion | The switch is the shared `Switch` (button with role switch, focus ring); the note and hint don't move. Manual check in the PR. |

## Risks and open questions

- A cut-off run that waits on an orphaned card still shows the manual Resume button beside the card (the gateway's
  `isLatestCutOff` rule, unchanged here). Answering the card or pressing Resume both carry the run on.
