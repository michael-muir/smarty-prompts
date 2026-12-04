# #309 Teams: share gateway-wide connections with the team

Issue: #309 · Milestone: Phase 9 · Requirements: FR-TEAM-3, FR-TEAM-4 · Design: TRD §8 (9-6) · Builds on #285, #286

## Goal

Under #285, Composio and Pipedream connections, API sources and Google or Microsoft connections are gateway
settings that only the team owner's runs use. Owner decision (2026-12-03): **owner can share**. They stay
gateway-wide (the owner's), and the team's owner or an admin can share each one with the team, so members' runs can
use it. This is per connection, not per person.

## Scope

- In: a `shared` flag on each of these connections; a route to set it (owners and admins); runs use a connection
  when the starter is the team owner (or local mode), or when it is shared; a "Share with the team" switch on each
  connection in Settings › Connected apps.
- Out: per-person catalog accounts (members connecting their own Composio, Pipedream, Google or Microsoft
  accounts). Mailboxes keep #285's rule: a mailbox uses only its owner's connection, so a shared Google
  connection doesn't give a member a Gmail mailbox.

## Design

- `teams/owner.ts` `usesConnection(owner, shared)`: true in local mode, for the team owner, or when shared. Each
  gateway-wide source's `prepare(botId, signal, owner)` (`ApiSourceIntegrations`, `ComposioIntegrations`,
  `PipedreamIntegrations`, `OwnAppIntegrations`) keeps only the connections this allows. `IntegrationRuns.prepare`
  no longer skips those sources outright for a member: it passes the owner on, and each source filters per
  connection.
- `auth/access.ts`: `TeamAccess.connection(shared)` states the same rule for a person (local or the team's owner,
  or shared); `canShareConnection` (= `canChangeGateway`) says who may change it. The route is a gateway setting,
  so `http.ts` already refuses members with 403.
- Stores: `ApiSource.shared?`, `CatalogConnection.shared?`, `OwnAppConnection.shared?` (absent = not shared, so
  existing data keeps today's rule). `ApiSourceStore.setShared`, `CatalogConnectionStore.update({shared})`,
  `OwnAppStore.update({shared})`, which keeps the flag across other updates.
- UI: `IntegrationsSection` shows the switch under each connection when the person is on a team (more than one
  person) and is its owner or an admin (`showsShareSwitch`). The note says whose chats can use it.

## Interfaces

- `PUT /api/v1/integrations/connections/:provider/:id/shared {shared: boolean}` → `{shared}`; 400 when not a
  boolean, 404 for an unknown connection, 403 for members.
- `GET /api/v1/integrations/connections` items gain `shared: boolean`.
- Client: `setIntegrationShared(provider, id, shared)`; IPC call `setIntegrationShared`.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| A member's run can use a shared connection and not an unshared one | `teams (#309): a member's run uses a connection shared with the team, and not an unshared one` |
| Unshared connections stay usable only by the owner's runs | same test (owner and local mode get all; member gets only personal apps) |
| Owner or admin only; enforced in TeamAccess | `teams (#309): only the team's owner and admins share a connection; TeamAccess says who may use one` (member PUT is 403) |
| Google and Microsoft connections keep the setting | `teams (#309): Google and Microsoft connections keep their share setting` |
| Route and list | `integration routes: keys, connect, list, bots, disconnect` |
| UI switch, keyboard, light and dark | `share with the team (issue 309)…` (integrations-view), review scene `settings-integrations-team` in dark and light; the switch is the shared `Switch` (a button with role switch, focus ring) |

## Risks and open questions

- An admin's own runs still get only shared connections, as #285 had it (only the team owner's runs got them).
- A shared connection acts as the owner's account: members' runs read and write with it. Each tool's permissions and approvals still apply.
