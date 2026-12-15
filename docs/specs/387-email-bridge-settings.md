# #387 Email bridge: Settings and guide

Issue: #387 · Milestone: Phase 13 · Requirements: FR-MAIL-6, FR-MAIL-7 (P-MAIL-1, P-MAIL-2, P-MAIL-6) · Design: TRD §12 (13-4)

## Goal

The owner gives a bot an email address from Settings › Bridges without reading a guide first: pick a connected mailbox,
optionally an alias, copy the address, say who may write, and link it to a bot. Mailboxes that can't send say how to
fix it, and the guide covers Gmail, Outlook and IMAP.

## Scope

- In:
  - Add dialog, app "Email": the `mailboxId` field is a picker of the person's mailboxes (`listMailboxes`, #280), the
    alias a text field, and the resulting address is shown live with Copy. A mailbox that can't send says why under
    the picker (and in the picker's label): "Reconnect to allow sending" for Gmail and Outlook, "Add an SMTP server"
    for IMAP. No mailboxes: a line pointing to Settings › Mailboxes. The allow list hint already names addresses and
    `@domain`; the email note adds that everyone else's mail is left unread.
  - An email bridge's details: the address with Copy; a "Bot" section instead of chats: the bridge-wide `*` link as
    "All email to this address → Nova · 3 email threads" with Unlink, or, when it isn't linked yet, a clear step "Link
    this address to a bot" (bot picker + Link, `PUT /bridges/:id/links/*`). Per-thread email links are hidden (counted
    only). No recent chats or chat-ID typing for email.
  - "Ignored email" in the details: `BridgeStatus.ignored` (sender, subject, reason in words, when), or a line saying
    nothing was ignored since the gateway started.
  - Settings › Mailboxes: IMAP add form gains optional SMTP server and port (465); each IMAP row has "SMTP" to set or
    change it inline (`PATCH /mailboxes/:id`, new call `setMailboxSmtp`); rows with `canSend: false` show an attention
    line ("Reconnect to allow sending: …" or "Add an SMTP server so email bridges can reply").
  - `docs/bridges.md`: an Email section.
  - Review scenes: `bridge-add-email`, `bridge-email` (address, link step done, ignored list), `mailbox-smtp`.
- Out (and where it goes instead):
  - A one-click OAuth reconnect from the mailbox row: the line points to Settings › Connected apps, where the account
    is connected again; the connect flow lives there.
  - Pruning per-thread links on the server: #392.
  - Changing a bridge's mailbox or alias after adding it: remove and add again, as for the other apps' settings (#357).

## Design

- `packages/ui/src/bridges/bridge-view.ts` (pure): `EMAIL_MAILBOX`, `EMAIL_ALIAS`, `emailAddress(address, alias)` (the
  server's `botAddress`), `APP_NOTES.email`, `emailLinks(bridge)` → `{ any?: BridgeLink; threads: number }`,
  `visibleLinks(bridge)` (email: the `*` link only), `IGNORED_REASONS`, `ignoredLine(mail, now)`.
- `packages/ui/src/mail/mailbox-view.ts`: `sendProblem(m)` (why a mailbox can't send, or undefined), `smtpProblems`,
  `MailboxForm.smtpHost/smtpPort`, `mailboxToNew` sends the SMTP server when given.
- `BridgeDialog`: loads mailboxes when Email is picked; renders the picker for `mailboxId`, the address preview after
  the alias. `BridgesPage` `BridgeDetails`: email address, Bot section, Ignored email.
- New call `setMailboxSmtp(id, {smtpHost, smtpPort?})` in contracts, client, IPC guard and review stub.

## Interfaces

- `packages/contracts/src/gateway-calls.ts`: `setMailboxSmtp: { args: [id: string, smtp: { smtpHost: string;
  smtpPort?: number }]; result: PublicMailbox }`; `GatewayClient.setMailboxSmtp` → `PATCH /mailboxes/:id`.
- The view helpers above.

## Test plan

| Acceptance criterion (from the issue) | Shown by |
| --- | --- |
| Email fields: mailbox picker, alias, address to copy | `bridges.test.ts` "the email address is the mailbox's with the alias as a plus tag"; scene `bridge-add-email` |
| Allow list hint for addresses and `@domain` | "the email note and hint…" |
| Ignored senders log | "ignored email reads as who, what and why"; scene `bridge-email` |
| Link this address to a bot (`*`) | "email bridges show the * link only, with a count of threads"; scene `bridge-email`; manual check |
| Per-thread links hidden | same test |
| Reconnect to allow sending | `mailboxes.test.ts` "mailboxes that can't send say how to fix it"; scene `mailbox-smtp` |
| SMTP fields on IMAP add and edit | "SMTP server is optional on add and checked when given"; `app/test/ipc.test.ts` `setMailboxSmtp`; scene `mailbox-smtp` |
| Guide | `docs/bridges.md` Email section (manual read) |
| Keyboard, focus, reduced motion | Manual check in the PR: Tab through the dialog and details, Copy, Link and SMTP Save; no new animation |

## Risks and open questions

- The address shown in the dialog is computed in the app the same way as the gateway's; the bridge row shows the
  gateway's own (`account`) once added.
