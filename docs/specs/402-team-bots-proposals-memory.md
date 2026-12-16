# #402 App: team bots, proposals and team memory

Issue: #402 (part 2 of 2) · Milestone: Phase 14 · Requirements: P-TEAM2-3, P-TEAM2-4, P-TEAM2-5 (FR-TEAM2-3,
FR-TEAM2-4, FR-TEAM2-5) · Design: TRD §13 (14-5) · Stacked on part 1 (`402-team-settings-invites-usage.md`)

## Goal

The app side of #399 and #400: a bot's owner adds it to the team, everyone sees the team bots, a member's change
reads "Proposed, waiting for review", the bot's owner and admins approve or reject proposals, and facts are
promoted to (and managed in) a team bot's memory.

## Scope

- In: "Add to team" in the bot panel (the bot's owner) with a choice about its secrets; a Team section in the
  panel of a team bot (owner, last active, routines, proposals, team memory); Team bots in Settings › Team;
  "Share with team" in Settings › Memory; the 202 answer turned into a "Proposed, waiting for review" note.
- Out: choosing secrets one by one (the gateway takes `keepSecrets: true | false`, below); editing a proposal.

## Design

- **Client**: a `202 {proposal}` answer is thrown as `GatewayError(202, "Proposed, waiting for review.")`, so
  every existing edit (rename, avatar, model, routines, computer) reports it without a new result type, and nothing
  is shown as saved. Other 202 answers (`{ok}`, `{runId}`, `{entryId}`) are unchanged. New methods:
  `addBotToTeam(botId, keepSecrets)`, `listProposals(botId)`, `decideProposal(botId, id, decision)` (the body,
  which is the replayed route's answer, is dropped; the app reads the list again), `promoteMemories(botId, ids)`,
  `teamMemories(botId)`, `demoteMemories(botId, ids)`, `deleteTeamMemory(botId, id)`.
- **Words** (`team/proposal-view.ts`, pure): a proposal's change in words ("Rename to Nova", "Add the routine
  Digest", "Share 2 facts with the team"), its status, and `failText(prefix, err)` that reads a 202 as the note.
- **Bot panel**: for a bot I own that isn't a team bot, a Team section with "Add to team". When the bot holds
  secrets, a dialog asks "Keep its secrets" or "Leave them behind" (radio, Keep checked); otherwise a plain confirm.
  For a team bot: Owner, Last active, Routines, then Proposals. The bot's owner and the team's owner and admins see
  pending ones with Approve and Reject, and the list is read again after each decision; members see their own with
  their status. Deciders also get Team memory: each fact with "Make personal" and Delete.
- **Settings › Team**: Team bots: each with its owner, last activity and routines' names.
- **Settings › Memory**: a fact with a team bot gets "Share with team" (a member's becomes a proposal, shown as the
  note); a team fact is labelled "Team".

## Interfaces

- Calls: `addBotToTeam: [botId, keepSecrets] → PublicBot`, `listProposals: [botId] → Proposal[]`,
  `decideProposal: [botId, proposalId, "approve" | "reject"] → undefined`, `promoteMemories: [botId, factIds] →
  Memory[]`, `teamMemories: [botId] → Memory[]`, `demoteMemories: [botId, factIds] → Memory[]`,
  `deleteTeamMemory: [botId, factId] → undefined`. IPC checks: ids, a boolean, the two decisions, 1 to 200 ids.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Add to team, owner only, choice about secrets | `proposal-view.test.ts` "who adds and decides…"; `ipc.test.ts` "team bots (#402)…"; scene `panel-team-add` |
| Team bots list with owner, last active, routines | "team bots (#402)…" ; scene `settings-team` |
| A member's edit shows "Proposed, waiting for review" | `gateway-client` test "a 202 proposal is thrown as the note"; "failText…" |
| Proposals: approve/reject for owner/admins, re-read; members see their own with status | "proposal words…"; scene `panel-team-bot` |
| Promote a fact; owner/admins list, delete, demote team facts | `ipc.test.ts`; scene `panel-team-bot` |
| Keyboard, focus, reduced motion | Manual: native buttons and radios; the dialog traps Tab and closes on Escape; no new motion |

## Risks and open questions

- Owner decision: the gateway keeps all of a bot's secrets or none (`keepSecrets`); the PRD's "choose which" would
  need a list of names on `POST /bots/:id/team`. The dialog offers keep all or leave all.
- On a team bot, `PATCH /bots/:id` is always proposable, so a member's pin or hide also becomes a proposal.
