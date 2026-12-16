# #401 Usage by person

Issue: #401 · Milestone: Phase 14 · Requirements: FR-TEAM2-6 (P-TEAM2-6) · Design: TRD §13 (14-4)

## Goal

`GET /usage` also totals usage per person, and a member sees only their own usage. The By bot / By person toggle
in Settings › Usage is #402.

## Scope

- In: `byPerson` in the usage summary; members' summaries limited to their own runs.
- Out: the app's toggle and "You" highlight (#402); per-person spending limits (out of scope for Phase 14).

## Design

- A run entry doesn't name a person, but the message that started it does (`user_message.authorId`, set for
  people on a team, routine runs and bridges included). `summarizeUsage` walks each bot's entries in order and
  gives each run to the author of the last message before it in that bot's transcript.
- A run with no author (saved before teams, or started by another bot) belongs to the team's owner, as other
  records without a person do (`teams/owner.ts`).
- Without a team (no owner) `byPerson` is empty: local mode is one person.
- `GET /usage` passes `onlyPerson` for a member, so `days`, `bots`, `byPerson` and `total` all count only their
  runs. Owners, admins and local mode see everyone's.

## Interfaces

- `UsageSummary.byPerson: (UsageTotals & { personId: string })[]`, most tokens first.
- `summarizeUsage(entries, { days, now, ownerId?, onlyPerson? })`.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| `byPerson` totals | `usage by person: a run is its message's author's…` |
| Members see only their own; owners and admins everyone | `usage by person http: owners see everyone, members only themselves` |
| No team: unchanged, empty `byPerson` | `usage by person: a run is its message's author's…`, existing `usage.test.ts` |

## Risks and open questions

- A run is attributed by the message before it. Runs in group chats started by another bot go to the owner.
