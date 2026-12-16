# #399 Team bots and change proposals

Issue: #399 · Milestone: Phase 14 · Requirements: FR-TEAM2-3, FR-TEAM2-4 (P-TEAM2-3, P-TEAM2-4) · Design: TRD §13
(14-2)

## Goal

A bot's owner can add a personal bot to the team. Everyone on the team uses it; its owner and the team's owner and
admins change it directly, and a member's change waits as a proposal until one of them approves it.

## Scope

- In: `POST /bots/:id/team`, `team` and `ownerId` on a bot, team bot details in `GET /bots`, proposals in
  `gateway.db` (`server/src/teams/proposals.ts`), `GET /bots/:id/proposals`, `POST /bots/:id/proposals/:pid`,
  the `membersEditTeamBots` setting (read through a small interface), a push to the proposer when decided.
- Out: the app's screens (#402). The team settings storage and its route (#398): until it merges, the gateway reads
  `membersEditTeamBots` through `Deps.teamSettings`, which defaults to false. Team memory and routines (#400).
  A bot has no per-bot instructions or skills on the API today (skills are gateway-wide), so "instructions" and
  "skills" changes are covered by whatever bot-editing route exists: the gate is per route, below.

## Design

**Making a team bot.** `POST /bots/:id/team {keepSecrets: boolean}`, by the bot's owner (sharing `admin`). The
gateway sets `team: true` and `ownerId` (the bot's owner, from the ownership table) on the bot, and shares the bot
with the team. With `keepSecrets: false` every secret the bot was given is deleted from its scope (the secret
store and `secretNames`), as when a bot is deleted; refused with 409 while the bot runs. Making a bot a team bot is
one-way here; un-sharing is the existing sharing route.

**Who edits directly.** `canEditDirectly(person, bot, membersEditTeamBots)` in `auth/access.ts`: local mode, the
bot's `ownerId`, and the team's owner and admins always; members only when `membersEditTeamBots` is on. A member
who edits directly through the setting acts with admin rights for that request on that bot only.

**Gated routes** (a team bot only; other bots are unchanged):

| Change | Route |
| --- | --- |
| name, face, model, provider, roles, voice, approvals (bot settings) | `PATCH /bots/:id` |
| computer settings | `PUT /bots/:id/sandbox` |
| routines | `POST /bots/:id/routines`, `PATCH`/`DELETE /bots/:id/routines/:rid` |
| memory (#400) | `POST /bots/:id/memory/promote` |

When the person can't edit directly, the request body is stored as a proposal and the route answers
`202 {proposal}`. A routine the member can't see can't be proposed on (404, as before).

**Applying.** A proposal's `change` is the route and body that would have made it (`{method, path, body}`).
Approving replays it through the same handler a direct edit uses, with the approver's rights (as an admin of that
bot) and the proposer as the owner of anything new (a routine). The approval's answer is the replayed route's
answer; when that is an error (the change no longer fits) the proposal stays pending. Rejecting marks it rejected.
Either way the proposer's devices get a `proposal` push (ids only).

**Listing.** `GET /bots` adds, for a team bot, `lastActiveAt` (its newest transcript entry) and `routines`
(`{id, name}` of the routines this person sees on it); `team` and `ownerId` come with the bot.

## Interfaces

- `Bot.team?: true`, `Bot.ownerId?: string`; `PublicBot.lastActiveAt?: number`, `PublicBot.routines?`.
- `Proposal {id, botId, by, change: ProposalChange, createdAt, status, decidedBy?, decidedAt?}`,
  `ProposalChange {method, path, body}`, `ProposalStatus = "pending" | "approved" | "rejected"` in `types.ts`.
- `ProposalStore(file)`: `add`, `get`, `list(botId)`, `decide`, `removeBot`.
- `POST /bots/:id/team {keepSecrets}` → 200 the bot; 403 unless its owner; 409 while running (secrets dropped).
- `GET /bots/:id/proposals` → all for the bot's owner and team owner/admins; a member's own otherwise.
- `POST /bots/:id/proposals/:pid {decision: "approve" | "reject"}` → approve: the replayed route's answer;
  reject: `200 {proposal}`; 403 for a member; 409 when already decided.
- `Deps.teamSettings?: () => {membersEditTeamBots: boolean}`, `Deps.proposals?`, `Deps.onProposalDecided?`.
- Push event `proposal` with `proposalId`, to the proposer's devices only.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| `POST /bots/:id/team` makes a team bot listed for everyone, with ownerId, lastActiveAt, routines | `team-bots.test.ts` "a bot added to the team is listed for everyone" |
| Secrets not kept leave the bot's scope | "secrets not kept are removed" |
| A member's edit is stored as a proposal and not applied (202) | "a member's change becomes a proposal" |
| Owner/admin approve applies through the same path; reject drops it; proposer notified | "approving applies the change", "rejecting drops it" |
| Only the bot owner or an admin decides | "a member can't decide" |
| `membersEditTeamBots` skips proposals | "membersEditTeamBots lets members edit directly" |
| Proposals persist in gateway.db | `ProposalStore` unit test |

## Risks and open questions

- Owner decision: the approval answers with the applied route's response rather than the proposal; the app (#402)
  re-reads the proposals list after deciding.
- When #398 lands, wire its stored `membersEditTeamBots` into `Deps.teamSettings` in `main.ts`.
