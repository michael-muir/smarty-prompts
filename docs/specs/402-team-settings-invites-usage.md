# #402 App: Settings › Team, invites and usage by person

Issue: #402 (part 1 of 2) · Milestone: Phase 14 · Requirements: P-TEAM2-1, P-TEAM2-2, P-TEAM2-6 (FR-TEAM2-1,
FR-TEAM2-2, FR-TEAM2-6) · Design: TRD §13 (14-5)

## Goal

The app side of #398 and #401: Settings › Team shows the team's name, everyone's role and last activity, invites
with a role and expiry, handing the team over, and the team's settings. Settings › Usage splits usage by bot or by
person. Part 2 (`402-team-bots-proposals-memory.md`) covers team bots, proposals and team memory.

## Scope

- In: Settings › Team (name, people, change role, remove, make owner with a confirm dialog, invites, team settings
  with the owner's invite mailbox), the invite dialog after reference `24-invite.png`, the By bot / By person switch
  in Settings › Usage with "You" highlighted, client methods, call contracts, IPC checks, review scenes.
- Out: team bots, proposals and team memory (part 2). Copying an invite's link after the app restarts (below).

## Design

- **Client** (`gateway-client.ts`): `team()` keeps `name` and `settings` from `GET /team`. New `invite(request)`
  (`POST /team/invites`, a single `NewInvite` or `{invites}` both come back as a list), `updateTeam(change)`
  (`PUT /team`) and `transferOwnership(userId)` (`POST /team/owner`). `TeamChange` and `InviteRequest` are in
  `types.ts`.
- **Rules and words** (`team/team-view.ts`, pure): who changes roles, removes, hands over and invites (as the
  gateway decides, so controls only show when they'd work), "Active 5 min ago", an invite's line ("Admin · emailed ·
  works until Dec 8"), splitting typed addresses, the expiry choices (1, 3, 7, 14, 30 days), and naming usage rows.
- **Team page**: a Team card with the name (an input for owners and admins, saved on Enter or blur); People with
  last activity, a role select (owner), Make owner (owner, confirm dialog) and Remove; Invites (shown to whoever may
  invite) with "Invite people", each pending or expired invite with Copy link (when this app made it) and Revoke;
  Team settings (owner and admins): Only admins invite, Members edit team bots, and for the owner "Send invites
  from", a select of their mailboxes that can send, or links only.
- **Invite dialog**: the reference's title, Team name (owners and admins) and an Email box "separated by commas",
  plus Joins as (Member, or Admin for owners and admins) and Link works for. "Create link" makes one link; the
  primary button sends to the addresses ("Make links" when no mailbox is set to send). The dialog then lists what
  was made: "Emailed", or a Copy link button, with the reason when an email couldn't be sent. Focus is trapped,
  Escape closes.
- **Usage**: when `byPerson` has rows (a team), a By bot / By person segmented control (radio inputs, as the period
  switch). By person lists names with avatars; my row reads "You" with an accent avatar and bold name.

## Interfaces

- Calls: `invite: [InviteRequest] → NewInvite[]`, `updateTeam: [TeamChange] → {name, settings}`,
  `transferOwnership: [userId] → Account`.
- IPC checks: `InviteRequest` keys only, at most 20 strings with `@`, role admin or member, 1 to 30 whole days;
  `TeamChange` keys only, name up to 200 characters, booleans, mailbox id or null; a non-empty user id.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Team name editable by owner and admins; roles, last active | `team-view.test.ts` "team roles…", "last active…"; scene `settings-team` |
| Change role, remove, transfer ownership with confirm | "team roles…"; manual check: Make owner opens the confirm dialog, Escape cancels |
| Team settings (admins invite, members edit, mailbox picker) | `ipc.test.ts` "team (#402)…"; scene `settings-team` |
| Invite dialog: emails or link, role, expiry 1-30 default 7 | "invite addresses…", "invite expiry…", `ipc.test.ts`; scene `settings-team-invite` |
| Pending and expired invites with copy link and revoke | "invites (#402)…"; scene `settings-team` |
| Usage By bot / By person with You highlighted | "usage by person (#402)…"; scene `settings-usage-person` |
| Keyboard, focus, reduced motion | Manual: native inputs, selects, radios and buttons with the shared focus styles; the dialog traps focus; no new motion |

## Risks and open questions

- The gateway keeps only a hash of an invite's token, so a link can be copied again only from the app session that
  made it (kept in memory, never saved). Elsewhere a pending invite shows Revoke only. Showing the link again would
  need the gateway to keep the token; that is a decision for the owner.
