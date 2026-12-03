# #283 Teams: roles, invites and accounts

Issue: #283 · Milestone: Phase 9 · Requirements: FR-TEAM-1 (P-TEAM-1) · Design: TRD §8 (9-4)

## Goal

Several people on one gateway: the first account is the team's owner, and owners and admins invite others by a
single-use link.

## Scope

- In: roles in `gateway.db` with a migration, invite links, the `/team` routes, removing people, per-person device
  lists, `Person` and the role checks in `access.ts`.
- Out: who owns bots and other resources and the shared access check (#284); per-person memory, secrets and
  approvals (#285); the Settings › Team screen and the invite sign-up screen (#286).

## Design

- Migration 3 adds `accounts.role` (`owner | admin | member`); the oldest existing account becomes `owner`. It
  adds `invites` (id, SHA-256 of a 256-bit token, creator, created, expires, used, revoked).
- `AuthStore`: `createAccount` makes the owner (only once, as before); `joinWithInvite(token, name, hash)` spends
  an open invite and makes a `member` in one `BEGIN IMMEDIATE` transaction; names stay unique (case-insensitive).
  `newInvite`, `invites`, `revokeInvite`, `inviteOpen`, `people`, `ownerId`, `setRole`, `removePerson`.
- `removePerson` deletes the person's devices and account; sessions go with them (foreign keys), and the route
  closes their open streams (`OpenResponses.end`), so their cookie and device tokens stop at once.
- `access.ts` gains `Person` (`local` or a person with a role), `personOf(who)`, `canManageTeam`, `canChangeRoles`.
  `local` is the launch token, the open loopback gateway and a device paired before accounts: it keeps the
  owner's rights, so local mode behaves as today.
- Rules: owners and admins invite, revoke invites and remove members; only the owner changes roles and removes
  admins; nobody becomes owner and the owner can't be removed.
- Devices: a person lists and removes only their own devices; local mode sees all, as before.
- Invite links are `<gateway>/#join=<token>` (changed in #286 so the web app at `/` opens them): the token sits in the
  fragment so it never reaches server logs.
  Checking and spending invites share a per-address limiter with sign-in's back-off.

## Interfaces

- `Account` gains `role: Role`; new `ROLES`, `Role`, `InviteSummary` in `server/src/types.ts`.
- `GET /team` → `{people: Account[], invites: InviteSummary[]}` (invites only for owners and admins).
- `POST /team/invites` → 201 `{invite, token, url}`; `DELETE /team/invites/:id` → 204.
- `DELETE /team/people/:id` → 204; `PUT /team/people/:id/role {role: "admin"|"member"}` → `Account`.
- Public: `POST /auth/invite {token}` → `{open}`; `POST /auth/join {token, name, password, device?}` → 201 with a
  cookie, or `{account, deviceId, token}` with `device`.
- `/auth/me` and sign-in return `role`.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Roles in gateway.db with migration | `team store: an existing gateway.db migrates with its account as the owner` |
| Invite links: single use, hashed, 7-day expiry, revocable, rate-limited | `team store: … single use, hashed, revocable and expire in 7 days`, `team store: tokens are kept only as hashes`, `team http: an invite link signs a person up once; a bad token is refused and rate-limited` |
| Owners/admins invite and remove; only owner changes roles; owner can't be removed | `team http: owners and admins invite and remove; only the owner changes roles; the owner stays` |
| Removing a person ends their sessions and device tokens | `team http: removing a person ends their sessions and device tokens at once` |
| Local mode unchanged | `team http: local mode (no accounts) is unchanged…` and the existing `auth-http` tests |

Also: `team http: a person sees and removes only their own devices`.

## Risks and open questions

- A device paired before any account existed keeps local rights after accounts appear (unchanged from #160).
  The owner can remove such devices in Settings › Devices.
- Only the owner may remove an admin (admins can't remove each other); a small reading of "owners and admins
  remove people" that avoids admins locking each other out.
