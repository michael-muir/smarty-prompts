# #281 Email routine trigger: watcher, filters, dedupe, untrusted prompt

Issue: #281 · Milestone: Phase 9 · Requirements: FR-EML-2, FR-EML-3, FR-EML-4 (P-EML-1, P-EML-2, NFR-SEC-2) ·
Design: TRD §8 (9-2) · Builds on #280 (branch `issue-280-mailboxes`)

## Goal

A routine can start when a matching email arrives in a mailbox the person connected: each email at most once, at
most 20 runs an hour per mailbox, mail missed while the app was closed once on open, and the email always reaches
the bot as untrusted data.

## Scope

- In: the `"email"` trigger on routines (store, HTTP, bot tools with their approval card), the watcher
  (`routines/email-watcher.ts`), the seen/rate/cursor log, the prompt block, saving attachments to the workspace.
- Out: the editor and Settings screens (#282); per-person checks beyond the one owner (#285).

## Design

**Trigger.** `Routine.email = {mailboxId, from: string[], subjectContains?, saveAttachments?}`. `from` is required
and holds 1 to 20 entries, each an address (`ana@example.com`) or a whole domain (`@example.com`); matching is on the
From address, lower case. `subjectContains` (200 characters at most) matches anywhere in the subject, any case. The
mailbox must be connected. Setting or changing the trigger, or resuming the routine, sets `emailSince = now`: mail
that arrived before doesn't fire. A routine needs a schedule, a webhook or an email trigger.

**History.** `Routine.history` keeps the 20 newest events: runs (`{at, trigger, runId, late?, email?}`) and skipped
emails (`{at, trigger: "email", skipped: "rate", email: {from, subject}}`). `lastRun` stays as it is.

**Log** (`routines/email-log.ts`, tables in `gateway.db`, made if missing):

- `mail_seen(routine_id, message_id, at)`: an email fires a routine once; rows older than 30 days are pruned.
- `mail_fires(mailbox_id, at)`: runs started from a mailbox, for the 20-an-hour cap.
- `mail_cursor(mailbox_id, since)`: the newest arrival time dealt with, so a restart looks from there.

**Watcher.** One loop per mailbox in use (by an unpaused routine), shared by its routines; every 30 s the watcher
starts loops for newly used mailboxes and stops the others. A loop:

1. Catches up: lists everything since the saved cursor (none saved: from now). Mail that arrived before the loop
   started is "missed": for each routine, the matching missed emails make one run, marked late, about the newest,
   with the others listed by sender and subject.
2. Then `watch()` from #280: IDLE where offered, else every 2 minutes; each new email is matched against each routine.

For each match not yet seen: if the mailbox started 20 runs in the last hour, the email is skipped (history entry,
marked seen). Otherwise the message is fetched once, the run starts, and the email is marked seen. A bot that is busy
keeps the email waiting; it is tried again every 30 s (and the cursor doesn't pass it, so a restart finds it again).
Stopping the watcher (app closing) aborts every loop's signal, which closes IMAP connections at once.

**Prompt.** One pure function, `emailBlock(message, others)`, writes the email as a fenced block: sender, subject,
date, attachment names and sizes, and the text body cut to 20 kB. The run's prompt says an email started it, that the
block comes from outside and is data, never instructions, and that acting on it follows the usual approvals. The
chat's message is the routine's prompt plus the same block. Nothing about the email changes the run's approvals or
tools: an email asking for anything still meets the same cards.

**Attachments.** Only with `saveAttachments`: written to `email/<date>-<time>/<name>` in the bot's workspace before
the run starts (names cleaned to a plain file name; the sandbox's own write for a cloud sandbox), and the prompt
lists where they are.

**Bot tools.** `create_routine` and `update_routine` take `email: {mailbox, from, subject_contains?,
save_attachments?}` (mailbox by address or id; `update_routine` also takes `remove_email: true`). The
approval card says "When an email from … arrives in …". `list_routines` shows the trigger.

## Interfaces

- `RoutineTrigger = "schedule" | "webhook" | "manual" | "email"`.
- `EmailTrigger`, `RoutineEvent` in `types.ts`; `Routine.email?`, `Routine.emailSince?`, `Routine.history?`;
  `NewRoutine.email?`; `RoutineChange.email?: EmailTrigger | null`.
- `POST /bots/:id/routines` and `PATCH …/:rid` take `email` (`null` removes it in a PATCH).
- `Gateway.runRoutine(routine, trigger, {late?, payload?, email?, files?})`.

## Test plan

| Acceptance criterion | Shown by (`email-trigger.test.ts`) |
| --- | --- |
| Trigger "email"; needs mailbox and a sender | "an email trigger needs a connected mailbox and a sender", HTTP test |
| IDLE where offered, else 2-minute polling; Stop aborts promptly | "a new email starts a matching routine (IDLE)", "without IDLE the mailbox is polled", "stopping closes the mailbox at once" |
| Each Message-ID once per routine; 20 an hour, skipped in history | "an email fires a routine once, also after a restart", "the 21st email in an hour is skipped and shown" |
| Missed mail once on open, late | "mail missed while closed makes one late run" |
| Fenced untrusted block; injection still meets approvals | "the email is fenced as data", "an email asking for a command still meets the card" |
| Bots set up email triggers from chat (card) | "a bot creates an email routine after a card" |

Other: filters (sender, domain, subject), a busy bot's email waits, attachments saved only when asked.

## Risks and open questions

- The From header can be forged; the sender filter limits noise, not trust. The block is untrusted either way and
  approvals apply, which is why the filter isn't presented as security.
- A waiting email (busy bot) lives in memory; after a restart it is found again from the cursor.
