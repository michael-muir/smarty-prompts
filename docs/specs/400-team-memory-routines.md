# #400 Team memory and team routines

Issue: #400 · Milestone: Phase 14 · Requirements: FR-TEAM2-5 (P-TEAM2-5) · Design: TRD §13 (14-3) · Stacked on #399

## Goal

What a team bot learns can be shared with the whole team, and routines on a team bot are the team's, while each
run still acts for one person.

## Scope

- In: `scope` on memory facts, `POST /bots/:id/memory/promote`, team facts in every run's memory, `forTeam` on
  routines made on team bots.
- Out: the app (#402). Settings › Memory keeps listing a person's own facts. A promoted fact stays listed for the
  person who saved it.

## Design

**Memory.** `Memory.scope?: "person" | "team"`. A missing scope means `"person"`, so saved files need no migration.
`MemoryStore.visibleTo(botId, owner)`, which feeds both `recall` and the block added to a run's prompt, now
returns the bot's team facts whoever saved them, the speaker's own facts with the bot, and the speaker's shared
facts. Everyone gets the team facts, and the speaker also gets their own personal ones. `forget` still drops only
the speaker's own facts.

`POST /bots/:id/memory/promote {factIds}` works only on a team bot. Each id must be a fact with this bot that
belongs to the person; anyone else's fact reads as missing (404). The bot's owner and the team's owner and admins
promote directly. A member's request becomes a #399 proposal. When it's approved, it is applied as the proposer,
so it is still the proposer's facts that are promoted.

**Managing team facts** (owner decision). The bot's owner and the team's owner and admins can list a bot's team
facts (`GET /bots/:id/memory?scope=team`), delete one (`DELETE /bots/:id/memory/:factId`), and move team facts
back to personal (`POST /bots/:id/memory/demote {factIds}`). A demoted fact goes back to the person who saved it,
and its `personId` never changed. A member is refused (403) rather than making a proposal, which is the simpler of
the two. Members still see only their own facts in Settings › Memory.

**Routines.** A routine created on a team bot gets `forTeam: true` and team visibility, so everyone sees it. Its
maker owns it. Its runs belong to that owner as before (#285): they use the owner's memory, vault and connected
apps, and only the owner (or a team admin on a shared bot) answers its approvals. A routine from an approved
proposal belongs to the proposer.

## Interfaces

- `MemoryScope = "person" | "team"`, `Memory.scope?`, `Routine.forTeam?: true`, `NewRoutine.forTeam?` in
  `types.ts`.
- `MemoryStore.promote(botId, ids): Memory[]`.
- `POST /bots/:id/memory/promote {factIds: string[]}` → `200 {memories}`; `202 {proposal}` for a member; 400 when
  the bot isn't a team bot or `factIds` isn't a list; 404 for a fact that isn't the person's with this bot.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Facts carry scope; promote moves them to team scope | `team-memory.test.ts` "promoting makes a fact the team's" |
| A member's promote is proposed, then applied as theirs | "a member's promote is a proposal" |
| Prompts include team facts for everyone, personal facts for the speaker | "team facts reach everyone; personal facts only their person" |
| Routines on a team bot have forTeam; runs belong to the routine's owner | "a team bot's routine is the team's and runs as its owner" |
| Owner/admins list, delete and demote team facts; members refused | "the bot's owner and admins list, demote and delete team facts; a member is refused" |

## Risks and open questions

- Owner decision: Settings › Memory lists a team fact only for the person who saved it; the bot's owner and admins
  manage all team facts through the routes above.
