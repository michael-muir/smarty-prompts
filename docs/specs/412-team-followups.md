# #412 Team polish follow-ups: invite links, which secrets, personal pin and hide

Issue: #412 · Milestone: Phase 14 · Requirements: FR-TEAM2-2, FR-TEAM2-3, FR-TEAM2-4 · Follows #398, #399, #402 ·
Design: TRD §13

## Goal

Three gaps left by #398, #399 and #402: a pending invite's link can only be copied in the session that made it; a
bot added to the team keeps all its secrets or none; and a member pinning or hiding a team bot makes a proposal,
although those are personal sidebar choices.

## Design

**Copy link on a pending invite.** The gateway keeps only a hash of each invite token, so it can't give the old link
back. `POST /team/invites/:id/link` issues a fresh token for the same invite (same id, role, address and expiry),
replacing the stored hash, so the old link stops working, and answers `200 NewInvite` (`{invite, token, url}`). Who
may call it is who may revoke it: the team's owner and admins, or the person who made the invite (403 otherwise).
A used, revoked, expired or unknown invite is 404 (`AuthStore.reissueInvite`).

In the app, Settings › Team shows Copy link on every pending invite. A link made in this session is copied as is;
otherwise the app calls the route, remembers the new link and copies it. The button's tooltip says a new link is made
and the one sent before stops working (an emailed invite's link included); that is the price of storing only
hashes, and the owner can always revoke and re-invite instead.

**Choose which secrets.** `POST /bots/:id/team {keepSecrets}` takes `true` (keep all), `false` (keep none) or a list
of secret names to keep; the bot's other secrets are deleted from its scope as before. Unknown names in the list are
ignored. Anything else is 400. The dialog needs the names, which the bot list never carries (#308: how many, never
which), so `GET /bots/:id/secrets` answers `{names}` (names, never values) to the bot's owner only (sharing
`admin`; 403 otherwise). The Add to team dialog lists the names with a checkbox each, all ticked; it sends `true`
when every box is ticked, else the ticked names. If the names can't be read it falls back to the keep-all or
keep-none choice.

**Pinning and hiding are personal.** `pinned` and `hidden` were stored on the bot, so one member's choice would
change everyone's sidebar. On a team bot, for a signed-in person, they are now kept per person in `auth.db`
(`bot_prefs`: person, bot, pinned, hidden; null is "not chosen") and laid over the bot in `GET /bots` and every bot
reply to that person. They never become a proposal and need no edit right: anyone who sees the team bot sets their
own. A `PATCH /bots/:id` on a team bot is split: `pinned`/`hidden` are validated (400 if not booleans) and saved
first; with nothing else in the body the answer is `200` with the bot; otherwise the rest goes on as before, applied
by someone who edits directly or proposed (`202 {proposal}` with only the rest in the proposal's body). Hiding the
main bot is still refused (409). Personal bots, and local mode, keep `pinned` and `hidden` on the bot as before.

## Acceptance criteria

1. Copying a pending invite's link makes a fresh link for the same invite (role, expiry), the old link no longer
   joins, the new one does; others' invites are 403 for a member; unknown or used ones are 404.
   Test: `server/test/team-polish.test.ts` "copying a pending invite's link".
2. `keepSecrets` accepts a list of names; only those are kept; bad values are 400; `true`/`false` still work.
   The names route is the owner's only. Tests: `server/test/team-bots.test.ts` "keepSecrets may name",
   "secrets not kept leave the bot's scope"; `packages/ui/test/team-view.test.ts` "Add to team sends";
   `app/test/ipc.test.ts`; `packages/client/test/proposals.test.ts`.
3. A member's pin or hide on a team bot applies to them alone with no proposal; a mixed PATCH applies the
   preference and proposes the rest; the owner's pin is theirs alone too. Test: `server/test/team-bots.test.ts`
   "pinning and hiding a team bot are each person's own".
4. Manual: Settings › Team › Copy link on an invite made before the app restarted copies a working link; the Add to
   team dialog for a bot with secrets lists them with checkboxes, all ticked.
