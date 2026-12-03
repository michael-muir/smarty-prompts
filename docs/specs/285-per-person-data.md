# #285 Teams: per-person memory, secrets, approvals and authors

Issue: #285 · Milestone: Phase 9 · Requirements: FR-TEAM-3, FR-TEAM-4 (P-TEAM-3, P-TEAM-4) · Design: TRD §8 (9-6)
· Builds on #284

## Goal

On a shared bot, each person's memory, vault and connected apps stay theirs. Messages say who sent them, and an
approval goes to the person who started the run.

## Scope

- In: `personId` on memories, vault items and connectors; runs use their starter's data, routines their owner's;
  `authorId` on user entries; room members; who may answer cards; peers tools limited to bots the starter sees.
- Out: the UI
  (#286). Bot secrets (`request_secret`) stay with the bot: sharing a bot shares the keys it was given.

## Design

- `teams/owner.ts`: `DataOwner = {id, teamOwner} | undefined` (undefined = local mode: everything) and
  `owns(owner, personId)`. A record with no `personId` is from before teams and is the team owner's.
- Stores: `MemoryStore.add/all/visibleTo/access` take the owner; `VaultStore.create` takes `personId` and keeps it
  on update; `vaultAccess` lists, finds and uses only the owner's items; `ConnectorStore.create(…, personId)` and
  `forBot(botId, owner)`; `ConnectorHub.prepare` and `IntegrationRuns.prepare` take the owner. Catalog
  connections and API sources are gateway settings made by owners and admins, so only the team owner's runs get
  them.
- Gateway: `useTeam(TeamInfo)` (`teams/info.ts` builds it from `gateway.db`). Every run has a `personId`: the
  message's author (`sendMessage`, `sendRoomMessage`), the cut run's author (`resumeRun`), the routine's owner
  (`runRoutine`), the starter of the run that messaged it (peers). The run's memory, vault and connectors use that
  person's data. `runStarter(runId)` says who started a live run. The peers tools list, read and message only
  bots the starter can see.
- HTTP: `/memory`, `/vault`, `/connectors` show and change only the caller's own records (others read as 404);
  vault grants and connector bot lists may name only visible bots; connectors started by a command need an owner
  or admin (they run on the gateway's computer). Messages carry `authorId`. Cards, choices and approvals can be
  answered by the run's starter, and on a shared bot by the team's owner and admins. Rooms list `members` (owner,
  or everyone when shared), also at `GET /rooms/:id/members`.

## Interfaces

- `user_message.authorId?`, `Memory.personId?`, `VaultItem.personId?`, `Connector.personId?`.
- `Gateway.useTeam(TeamInfo)`, `Gateway.runStarter(runId)`; `sendMessage(…, authorId?)`,
  `sendRoomMessage(…, authorId?)`.
- Rooms gain `members: {id, name}[]`; `GET /rooms/:id/members`.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| User entries carry authorId; group chats list members | `team data: user entries carry their author; group chats list members` |
| Approval cards go to the run's starter; admins can answer on shared bots | `team data: approval cards go to the run's starter; admins can answer on shared bots` |
| Memory, vault, connectors (and mailboxes) keyed by person; runs use the starter's, routines the owner's | `team data: one person's secret or memory…`, `team data: connected apps are per person…`; routines: `TeamInfo.routineOwner` (the routine's owner, #284) passed as the run's `personId` |
| One person's secret or memory never appears in another's run | `team data: one person's secret or memory never appears in another's run on a shared bot` |

Also `data owner: records from before teams are the team owner's; local mode sees all`.

## Mailboxes (#280)

#280 stores each mailbox under an `ownerId`. `mailboxKey(owner)` picks it: `"owner"` for the team owner (and local
mode), which is where mailboxes from before teams already are; the account id for everyone else. `/mailboxes`
lists, reads and removes only the caller's. `hasConnector(id, ownerId)` lets a Gmail or Outlook mailbox use only its
owner's connection (Google connections are a gateway setting, so the team owner's). Email triggers (#281): a routine runs as
its owner and the watcher fires it only for a mailbox under its owner's key (`EmailWatcher` `ownerKey`); the routine
routes refuse a trigger on a mailbox that isn't the routine owner's, and a run's routine tools list its starter's
mailboxes. Tests: `teams (#285): a routine reads only its owner's mailboxes` (email-trigger) and the team data test below. Test: `team data: mailboxes are per
person, and nobody reads mail through someone else's connection`.

## Risks and open questions

- Bot secrets are the bot's, not the person's (FR-TEAM-4 names memory, vault, connected apps and mailboxes).
- Catalog connections (Composio, Pipedream) and API sources stay gateway-wide and only reach the team owner's
  runs; per-person catalog accounts can come later.
