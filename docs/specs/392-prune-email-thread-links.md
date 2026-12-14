# #392 Email bridge: prune old per-thread links

Issue: #392 · Milestone: Phase 13 · Requirements: FR-MAIL-3 · Design: TRD §12 (13-1)

## Goal

A busy email address doesn't build up an endless link list: links for email threads with no mail for 30 days are
removed. The threads in the bot's chat stay.

## Scope

- In: a last-activity time on per-thread links; pruning email bridges' per-thread links idle for 30 days, on start and
  daily.
- Out (and where it goes instead): hiding per-thread links in Settings' link list (#387, the UI).

## Design

- `BridgeLink.lastActive?` (ms). `BridgeStore.touch(id, chatId, now)` sets it when a message comes through a chat's
  per-thread link (a link with a `threadId` other than `*`), at most once an hour per link, so a busy thread doesn't
  rewrite `bridges.json` on every email. The manager calls it for each allowed `message` event.
- `BridgeStore.pruneIdleThreads(now, idleMs = THREAD_LINK_IDLE_MS)` (30 days): for `email` bridges only, removes links
  that have a `threadId`, aren't `*`, and whose `lastActive ?? linkedAt` is older than `idleMs`. Other apps' thread
  links were linked by the owner and are never pruned.
- `BridgeManager.startAll()` prunes once, then every `PRUNE_EVERY_MS` (a day) on an unref'd timer, cleared by
  `stopAll()`. `prune()` logs the count and never throws (a failed write is logged).
- A later email in a pruned thread comes through the `*` link again and starts a new thread in the bot's chat (as
  #384 does for a new thread). The old thread and its transcript stay.

## Interfaces

- `BridgeLink.lastActive?: number`.
- `BridgeStore.touch(id, chatId, now?)`, `BridgeStore.pruneIdleThreads(now?, idleMs?)`, `THREAD_LINK_IDLE_MS`.
- `BridgeManager.prune()`, `PRUNE_EVERY_MS`.

## Test plan

| Acceptance criterion (from the issue) | Shown by |
| --- | --- |
| Links for email threads idle 30 days are pruned, on start and daily | `bridge-email-prune.test.ts` "email thread links idle for 30 days are pruned on start…" |
| The `*` link, active threads and other apps' links stay; the change is saved | same test |
| Activity is noted without rewriting the file on every email | "a thread link is touched at most hourly" |

## Risks and open questions

- A thread quiet for over 30 days that gets a reply starts a new thread in the bot's chat rather than continuing the
  old one. That's acceptable: the old context is a month old, and the email itself quotes the history.
