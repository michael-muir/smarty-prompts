# #398 Team: name, last active, invites with role and expiry, ownership

Issue: #398 · Milestone: Phase 14 · Requirements: FR-TEAM2-1, FR-TEAM2-2 (P-TEAM2-1, P-TEAM2-2) · Design: TRD §13
(14-1)

## Goal

The gateway side of a named team: everyone's last activity, invites by email or link with a role and an expiry,
handing the team to someone else, and team settings. The app's Team page is #402.

## Scope

- In: `GET`/`PUT /team`, `POST /team/owner`, `POST /team/invites` with `emails`, `role` and `expiresInDays`,
  expired invites listed and refused, revoke, settings `invitesByAdminsOnly`, `membersEditTeamBots` (stored only),
  `inviteMailboxId`, invite emails through `mail/send.ts`.
- Out: the UI (#402); using `membersEditTeamBots` (#399).

## Design

- `auth/store.ts`, migration 6: `accounts.last_active_at`; `invites.role`, `invites.email`, `invites.sent_by`; a
  `team_settings` key/value table (JSON values) for the name and settings.
- Last activity: set on sign-in (a new session) and moved by `sessionFor` in the same throttled block as a session's
  `last_seen_at`, and only when the person's value is a minute old, so it's written at most once a minute per
  person whichever device they use.
- Invites: `newInvite(createdBy, {role, email, days})`; days 1 to 30 (default 7). Joining gives the invite's role.
  `invites()` lists unused, unrevoked invites, including those that expired in the last 30 days (`expired: true`);
  expired ones are still refused at join and can be revoked.
- Who invites: owners and admins; with `invitesByAdminsOnly: false` members may too, but only as members. Owners
  and admins see every invite; others see their own, and may revoke their own.
- Emails: `POST /team/invites {emails}` makes one invite per distinct address (at most 20). When the owner has
  chosen a sending mailbox (`inviteMailboxId`, one of the owner's that can send), the gateway sends each invite with
  the new `sendMessage` in `mail/send.ts` (SMTP, Gmail `messages/send`, Graph `sendMail`) and marks it
  `sentBy: "email"`. Otherwise, or if a send fails, the link comes back for the inviter to send (`sendError` says
  why). Addresses aren't logged.
- `POST /team/owner {userId}`: owner only; in one transaction the owner becomes an admin and the person the owner.
- The new routes live in `teams/routes.ts`; `http.ts` calls it and keeps the people and role routes.

## Interfaces

- `Account.lastActiveAt?: string`.
- `InviteSummary` adds `role: "admin" | "member"`, `email?`, `sentBy: "email" | "link"`, `expired: boolean`.
- `NewInvite.sendError?`; `NewInvites { invites: NewInvite[] }`; `INVITE_DAYS`.
- `TeamSettings { invitesByAdminsOnly, membersEditTeamBots, inviteMailboxId }`; `TeamState { name, settings,
  people, invites }` is `GET /team`; `TeamView` gains optional `name` and `settings`.
- `PUT /team {name?, invitesByAdminsOnly?, membersEditTeamBots?, inviteMailboxId?}` (owner and admins; the mailbox
  by the owner only) → `{name, settings}`.
- `POST /team/invites {emails?, role?, expiresInDays?}` → 201 `NewInvite` without `emails` (as before), else 201
  `NewInvites`.
- `POST /team/owner {userId}` → 200 the new owner's `Account`.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Team name, editable by owner and admins | `team http: name, settings, roles on invites…` |
| lastActiveAt, at most once a minute | `team store: last activity moves at most once a minute…` |
| Invites with role and expiry 1-30 days, default 7 | `team http: name, settings, roles on invites…`, `team store: last activity…` |
| Expired invites refused and listed | `team store: the first account is the owner…` (team.test.ts) |
| Revoke | `team http: name, settings, roles on invites…`, existing team tests |
| Invites by email sent from the team mailbox, else links | `team http: invites by email are sent…` |
| Transfer ownership, owner only, old owner admin | `team http: only the owner hands the team over…` |
| The old owner keeps their own things | `team store: the old owner keeps what was theirs by rule…`, `team http: after a hand-over the old owner keeps…` |
| invitesByAdminsOnly (default true), membersEditTeamBots stored | `team store: name and settings…`, `team http: name, settings…` |

## Risks and open questions

- Decided by the owner: the old owner keeps their own things. Some are theirs only by rule (things saved before
  teams with no person id, mailboxes, memories and connections under the "owner" key, bots and items with no
  ownership row). `AuthStore.unrecordedOwnerId()` names who that rule points at; at the first hand-over it is
  recorded as the old owner (team setting `unrecordedOwner`) and ownership rows with no owner are stamped with
  them. Every place that applied the rule (`dataOwner` callers, `TeamAccess.sharing`, the mail connector check)
  now asks `unrecordedOwnerId()`, so the new owner gets the role and none of the old owner's data. If the keeper
  later leaves the team, their things pass to the owner, as a removed person's do.
- The invite mailbox is the old owner's, so a hand-over clears `inviteMailboxId`.
