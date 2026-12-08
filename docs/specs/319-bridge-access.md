# #319 Bridge allow lists and access: people filter, team sharing, secrets

Issue: #319 · Milestone: Phase 10 · Messaging bridges · Requirements: FR-MSG-7, FR-MSG-8 (and FR-TEAM-3's
`authorId`) · Design: [TRD §9](../TRD.md) (10-2), on the core from [#318](318-bridge-core.md)

## Goal

Only allowed people reach a bot through a bridge, a bridge fits a team like every other owned thing, and a
bridged run uses the memory and secrets of the person who sent the message.

## Scope

- In: the allow check extended to team membership; `Bridge.people` (platform user → account) and the claim
  routes; owner-only changes and the share switch (`PATCH {visibility}`); `Delivery.authorId` and the sink
  starting the run as that person; tests for the filter, claims, access and redaction.
- Out: the Settings › Bridges screen for all of this (#326); streaming replies (#320); approvals (#321).

## Design

- **Allow list** (FR-MSG-7): unchanged from #318 — `allow` is required, empty ignores everyone, and every
  message, press, edit and delete from anyone not on it is dropped before the sink and counted in
  `status.dropped`. New: an id claimed by an account that has since left the team is dropped too
  (`ManagerOptions.isMember`, wired to the auth store in `main.ts`).
- **Who sent it** (FR-MSG-8, "runs use the linked sender's memory and secrets"): `Bridge.people` maps a platform
  user id on the allow list to a team account. Each person claims their own id
  (`PUT /bridges/:id/people/:userId`), so nobody can make another person's account answer, nor use their
  memory or vault. A claimed id is first come: a second person gets 409 and asks the owner, who can remove any
  claim. Taking an id off the allow list drops its claim. `senderOf(bridge, userId)` is the claimed account,
  else the bridge's owner (what #318 did for everyone).
- **The run**: the manager puts `authorId = senderOf(...)` on each `Delivery`. The sink checks that person can
  see the target bot (`seesBot`) and refuses in the chat otherwise ("You don't have access to that bot…"), then
  calls `gateway.sendMessage(..., authorId)`; the gateway already runs with that person's memory, vault and
  connected apps, and writes `authorId` on the user entry.
- **Access** (`access.ts`): bridges are `Sharing` records. Seeing one is `canSee`; changing it (name, allow
  list, visibility, links, check) and deleting it is `canAdmin` — only the owner, even for a team bridge, as
  FR-MSG-8 says. Links go only to bots the caller (so, the owner) can see, as in #318. Team members on a shared
  bridge can see it and claim their own id.
- **Tokens** (FR-MSG-8): already in the secret store (keychain, or the vault file) under `bridge:<id>/<name>`
  since #318 and redacted from status and logs; a test now checks the file, route answers, the text handed to
  the gateway (the model's context), the chat replies and the logs together.

## Interfaces

- `Bridge.people?: Record<string, string>` in `server/src/types.ts` (optional; old files load unchanged).
- `Delivery.authorId?: string`, `ManagerOptions.isMember?` in `manager.ts` (optional; adapters unaffected).
- `BridgeStore.claim(id, userId, accountId)`, `unclaim(id, userId)`; `update` drops claims for ids leaving `allow`.
- `server/src/bridges/people.ts`: `senderOf(bridge, userId)`.
- Routes: `PATCH /bridges/:id {name?, allow?, visibility?}` owner only (was edit rights); `POST .../check` and
  links owner only; `PUT /bridges/:id/people/:userId` (400 local mode or not on the allow list, 409 claimed by
  someone else); `DELETE /bridges/:id/people/:userId` (the claimer or the owner).

## Test plan

All in `server/test/bridge-access.test.ts`, offline with the fake app.

| Acceptance criterion | Shown by |
| --- | --- |
| Allow list of platform user IDs required; an empty list ignores everyone | "an empty allow list ignores everyone…" |
| Messages, presses and edits from others dropped before any bot or model sees them, counted in status | "an empty allow list ignores everyone; messages, presses and edits from others are dropped and counted" |
| Bridges are private or team resources checked by access.ts; only the owner edits; team bridges link only bots the owner can see | "routes: only the owner changes or shares a bridge…"; #318's "routes: … links only to visible bots" |
| Runs use the linked sender's memory and secrets | "runs use the sender's own account when they claimed their id…", "the sink starts the run as the sender…" |
| Tokens in vault/keychain; redaction test shows none in transcript, logs, errors or model context | "tokens stay in the secret store: none in the file, route answers, the model's message or the logs" |

## Risks and open questions

- Claims are first come. A member could claim an allowed id that is really someone else's; the effect is that
  those messages run with the claimer's own memory and secrets (nothing of anyone else's), and the owner can
  remove the claim. A platform-side proof (a code sent in the chat) would close this and can follow if wanted.
- An unclaimed allowed id still runs as the bridge's owner, as in #318: putting someone on the allow list is the
  owner lending them the bot.
