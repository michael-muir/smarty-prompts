# #286 UI: Settings › Team, invite sign-in, share switches, author names

Issue: #286 · Milestone: Phase 9 · Requirements: P-TEAM-1, P-TEAM-2, P-TEAM-3 · Design: TRD §8 (9-7) · Builds on #285

## Goal

The team in our apps: see and manage people, join from an invite link on any device, share a bot and its
computer, and see who said what in a shared chat.

## Scope

- In: Settings › Team; joining from an invite link in the web, desktop and phone apps; the share switches in a
  bot's panel and the shared mark on its tile; author names and initials on messages; the review scene.
- Out: sharing routines and library items from the UI (the API has it, #284); per-person pins.

## Design

- Invite links become `<gateway>/#join=<token>` (server, #283): the web app is served at `/`, so the link opens
  it, and the token stays in the fragment. `packages/contracts/src/invite.ts` parses them for every app.
- Client: new calls `team` (me, people, invites; `me` null in local mode), `createInvite`, `revokeInvite`,
  `removePerson`, `setPersonRole`, `setBotSharing`, `setComputerSharing`, in the contracts, the client, the call
  map and the desktop IPC checks. `PublicBot` and `PublicRoom` gain the optional sharing fields the gateway sends.
- `packages/ui/src/team/team-state.ts`: the team read once and shared through `useSyncExternalStore`;
  `isTeam` (more than one person), `personOf`, `initials`.
- Settings › Team (`TeamPage.tsx`): shown only with accounts. People with initials, role and join date; the
  owner changes roles with the native select; owners and admins remove members (owner also admins) after a
  confirm; "Make an invite link" shows the link once with Copy; open invites can be turned off.
- Bot panel: a Sharing section with two switches, "Shared with the team" and "Computer shared". Only the bot's
  owner can change them; others see who owns it. Making a bot private also makes its computer private.
- Sidebar: a shared bot's tile gets a small two-people mark (lower left; the unread badge keeps the lower right)
  and "shared with the team" in its accessible name.
- Chat: a message from someone else on a team shows their initials and name above it; your own don't.
- Joining: web `JoinTeam` screen when the page opens with `#join=` (checks the link first, then name and
  password, then the token leaves the address bar); desktop "My server" form takes an invite link in the address
  field and becomes "Join the team" (`WhereChoice` kind `join`, `joinTeam` in `server-connect.ts`); the phone's
  Pair screen does the same (`join` in `device.ts`).

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Settings › Team: people, roles, invite link, remove | Review scene `settings-team`; screenshots in the PR; server routes tested in #283 |
| Sign-up from an invite link (web, desktop, mobile) | web e2e `join a team from an invite link (#286)` (all engines and widths); `server-connect.test.ts` `joining a team (#286)…`; mobile `device.test.ts` `joining a team (#286)…`; `team.test.ts` invite link parsing |
| Share switch on bots and computers; shared badge in lists | Screenshots (panel, sidebar tile); `PUT …/sharing` tested in #284 |
| Author names and avatars on messages in shared chats | Screenshots; `team.test.ts` `names show only with more than one person` |
| Keyboard, focus, light/dark, reduced motion, narrow and mobile | Manual check with the screenshots: every control is a native button, select or switch with the focus ring; captures at 1280, 820 and 390 wide in light and dark, and with reduced motion |

## Risks and open questions

- The desktop and phone join forms aren't captured as screenshots (they need Electron and Capacitor); their
  request code is tested, and they reuse the onboarding form styles.
