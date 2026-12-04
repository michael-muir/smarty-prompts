# #308 Teams: warn that sharing a bot shares its secrets

Issue: #308 · Milestone: Phase 9 · Requirements: FR-TEAM-4 (P-TEAM-4) · Design: TRD §8 (9-6) · Builds on #285, #286

## Goal

Secrets a bot asked for with `request_secret` stay with the bot (#285), so sharing the bot lets team members' runs
use them. Owner decision (2026-12-03): **warn on share**. The share switch says how many secrets the bot holds and
asks to confirm; the secrets stay with the bot.

## Scope

- In: a secret count on the bot the API returns; a note under "Shared with the team" naming the count; a confirm
  step before turning sharing on for a bot that holds secrets.
- Out: moving secrets to a person, or hiding them from shared runs (the owner chose to keep them with the bot).
  Turning sharing off, and bots with no secrets, need no confirm.

## Design

- `PublicBot.secretCount?: number`: `publicBot()` in `http.ts` counts `Bot.secretNames`. Only the count leaves
  the gateway, never names or values; absent when the bot holds none.
- `packages/ui/src/team/share-warning.ts`: pure text helpers `secretsLabel`, `secretsNote(count, shared)` and
  `shareConfirmText(name, count)`.
- `BotPanel` `SharingSection`: the note shows under the switch for the bot's owner; turning the switch on with
  secrets opens the existing `ConfirmDialog` (Cancel focused, Escape cancels, Tab stays inside); Share calls
  `onShare("bot", true)`. Cancel puts focus back on the switch. Errors show in the dialog.

## Interfaces

- `PublicBot.secretCount?: number` (contracts re-export the server type).

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| The switch names how many secrets the bot holds | `share warning (issue 308): names how many secrets…` (packages/ui team.test.ts) |
| The confirm step names the count; the secrets stay with the bot | same test, and the `panel-share-secrets` review scene |
| No secret names or values are shown | `http: a keychain that can't save answers 503, and bots never show their secret names, only how many` |
| Keyboard, focus, light/dark, reduced motion | Manual: review captures in dark and light; `ConfirmDialog` traps Tab, focuses Cancel, Escape cancels; no new motion |

## Risks and open questions

- Anyone who can see the bot sees the count. A count says nothing about the secrets, so this is fine.
