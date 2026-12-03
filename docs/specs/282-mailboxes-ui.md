# #282 UI: Settings › Mailboxes and the email trigger in the routine editor

Issue: #282 · Milestone: Phase 9 · Requirements: P-EML-1 · Design: TRD §8 (9-3) · Builds on #280 and #281

## Goal

A person connects, checks and removes mailboxes in Settings, and picks "When an email arrives" in the routine
editor, with the routine's recent runs and skipped emails in view.

## Scope

- In: Settings › Mailboxes; the routine editor's email trigger and history; the gateway calls (contracts, client,
  Electron IPC checks); list lines and chat labels for email runs; review scenes.
- Out: Gmail and Outlook sign-in (#289, #290). Until then the Gmail and Outlook choices list the connected apps the
  person already has and say to connect the account under Connected apps first.

## Design

**Calls** (`packages/contracts/src/gateway-calls.ts`, client, IPC): `listMailboxes`, `addMailbox(NewMailbox)`,
`checkMailbox(id)`, `removeMailbox(id)`. `createRoutine` and `updateRoutine` pass `email` on; the IPC checks accept
it (and `email: null` in a change).

**Settings › Mailboxes** (`settings/MailboxesPage.tsx`, after Vault in the nav). An intro line ("Routines can start
when an email arrives in a mailbox you connect…"), then one row per mailbox: an icon by kind, the address, and
"IMAP · imap.example.com · Checked 5 min ago" (or why its last check failed). Each row has Check and Remove. Remove
asks first and says that routines using it stop starting from email. "Add mailbox" opens a dialog:

- Kind as three radio buttons: IMAP, Gmail, Outlook.
- IMAP: email address, IMAP server, port (993), user name (optional, the address by default), app password. A hint
  says to use an app password and that the connection is always encrypted (TLS).
- Gmail / Outlook: a list of the connected apps to use; none: a note to connect the account in Connected apps.
- Add checks the sign-in (the gateway answers within 20 s); its error shows in the dialog. Escape and Cancel close.

**Routine editor.** Under Webhook, a "When an email arrives" switch. On: Mailbox (select; none connected: a hint to
connect one in Settings › Mailboxes), From (addresses or @domains, comma-separated, required), Subject contains
(optional) and a "Save attachments" switch. The schedule hint and the "would never run" check count the email
trigger. Editing a routine with history shows "Recent runs": up to 5 lines like "Today 9:02 · Email from
bills@… · Invoice 42" and "Today 9:05 · Skipped: 20 runs this hour · Invoice 43".

**Lists and chat.** A routine's list line says "When email arrives from …" and, if paused, "Paused". A message an
email started is labelled "Routine · Invoices · email".

Everything uses existing tokens and classes (connector list rows, settings inputs, `Switch`, `Select`,
`ConfirmDialog`); no new colours. Dialogs keep focus inside and return it to their opener; every control has a
visible focus state; nothing animates beyond what the existing dialogs do (which respect reduced motion).

## Interfaces

- `Calls.listMailboxes: {args: []; result: PublicMailbox[]}`, `addMailbox: {args: [NewMailbox]; result:
  PublicMailbox}`, `checkMailbox: {args: [id]; result: PublicMailbox}`, `removeMailbox: {args: [id]; result:
  undefined}`.
- `RoutineForm` gains `email`, `mailboxId`, `senders`, `subject`, `saveAttachments`; `historyLines(routine, now)`.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Settings › Mailboxes: add (IMAP, Gmail, Outlook), check, remove | `packages/ui/test/mailboxes.test.ts` (form checks and input built per kind); review scenes "settings-mailboxes", "mailbox-add"; manual check in the PR |
| Routine editor: email trigger with mailbox, senders, subject filter, save attachments | `packages/ui/test/routines.test.ts` (form to new routine and change, problems); review scene "routine-email" |
| Run history shows email runs and skipped ones | `historyLines` test; review scene "routine-email" |
| Keyboard, focus, light/dark, reduced motion; screenshots | Review captures in dark and light; manual keyboard pass written in the PR |

IPC checks: `app/test/ipc.test.ts` gains the mailbox calls and routine email shapes.

## Risks and open questions

- The Gmail/Outlook choice depends on #289/#290's connectors; until they land it lists every connected app.
