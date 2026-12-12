# #385 Email bridge: reply by email in the thread

Issue: #385 · Milestone: Phase 13 · Requirements: FR-MAIL-4, FR-MAIL-5, FR-MAIL-6 · Design: TRD §12 (13-2)

## Goal

The bot answers by email in the same thread, from its address, with its files attached; approvals arrive as a
numbered list answered with `approve N` / `deny N`.

## Scope

- In: `mail/send.ts` (SMTP for IMAP mailboxes, Gmail `users.messages.send`, Graph `/messages/{id}/reply`); SMTP host
  and port on IMAP mailboxes (types, store, add and `PATCH /mailboxes/:id`); `gmail.send` in the Google connector's
  mail scopes; detecting connections that lack the send scope (`canSend` on mailboxes; the bridge refuses to start);
  the adapter's `send`.
- Out: the "Reconnect to allow sending" button, the IMAP form's SMTP fields and the guide (#387).

## Design

- **New dependency `nodemailer` 10.6.1** (pinned exactly; owner approved). Reason: SMTP with STARTTLS, AUTH and
  MIME (multipart text + HTML + attachments, header folding, encodings) is a large, security-sensitive surface; the
  library is the standard, has no dependencies, ships its own types, and is the same author's stack as `imapflow`
  and `mailparser` already used for #280. It also builds the RFC 822 message Gmail's API takes (stream transport),
  so there is one MIME writer for both. 10.6.1 is the newest release older than two weeks.
- `sendReply(deps, mailbox, reply, signal)`:
  - IMAP: SMTP to `smtpHost`, port `smtpPort` (default 465, TLS from the start); any other port uses STARTTLS with
    `requireTLS: true`, so a server that won't upgrade is refused, never used in the clear. Same user name and app
    password as IMAP. A generated Message-ID in the sender's domain. An abort closes the connection.
  - Gmail: the raw message (base64url) to `messages/send` with the thread's `threadId`.
  - Outlook: `POST /me/messages/{id}/reply` with the HTML body and file attachments; Graph sets the reply headers.
  - 401/403 from the APIs → `MailError("signin", "…Reconnect it to allow sending.")`; no server text is kept.
- `replySubject` adds `Re: ` once; `simpleHtml` turns the Markdown into escaped HTML (paragraphs, breaks, bold,
  italics, code, links). The plain part is the Markdown as written (FR-MAIL-4).
- Adapter `send(chatId, message)`: replies to the thread's last email (kept in state by #384): to its sender, from
  the bot's address, In-Reply-To its Message-ID, References the thread so far. Files over the limit are named in
  the text instead. The sent Message-ID goes into `state.sent` (so a reply to it finds its chat, and #386 ignores
  it) and the thread's references. `edit` does nothing; `limits.canEdit` is false, so the core sends one reply when
  the run is done, and `limits.buttons` 0, so approval cards go without buttons, keeping their `approve N` /
  `deny N` line (the existing parser answers them from the reply's new part).
- FR-MAIL-6: `MailDeps.grantedScopes(connectorId)` (main wires the Google own-app tokens' `scope` and the
  connector store's). `cantSend(d, m)` says why a mailbox can't send: an IMAP mailbox without SMTP, or a sign-in
  whose scopes lack `gmail.send` (or full `mail.google.com`) / `Mail.Send`. Unknown scopes pass. The email
  factory's `check` and `connect` throw `BridgeAuthError` with that text, so the bridge shows it and doesn't retry.
  `GET /mailboxes` gives `canSend: false` for them.
- Mailbox store: `smtp_host`, `smtp_port` columns, added to an existing table when it's opened.

## Interfaces

- `sendReply`, `MailReply`, `Sent`, `SmtpOptions`, `replySubject`, `simpleHtml`, `buildMessage` in `mail/send.ts`.
- `Mailbox.smtpHost?`, `Mailbox.smtpPort?`; `NewMailbox` (imap) `smtpHost?`, `smtpPort?`;
  `PublicMailbox.canSend?`.
- `PATCH /mailboxes/:id {smtpHost, smtpPort?}` → the mailbox (an empty host clears it).
- `MailDeps.grantedScopes?`, `cantSend`, `mailboxView`, `setSmtp`, `RECONNECT_TO_SEND`, `SEND_SCOPES`.
- `EmailOptions.send?` (tests).

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| SMTP for IMAP, TLS required, same app password | `SMTP: TLS is required on every port…` |
| Gmail send with threadId | `Gmail sends the raw reply in its thread…` |
| Graph reply | `Outlook replies to the message through Graph…` |
| In-Reply-To / References / Re:, text + HTML | `the reply is threaded…`, `replies say Re: once…` |
| Send scopes asked; old tokens detected, bridge refuses to start | `connections without the send scope…`, `an email bridge on a mailbox that can't send won't start` |
| SMTP settings on mailboxes | `IMAP mailboxes take an SMTP server…` |
| Reply in thread with files; canEdit false; buttons 0, numbered approvals | `the bridge replies in the thread with its files…` |

No real mail server is contacted: SMTP is replaced by a recorder, the APIs by a fake fetch.

## Risks and open questions

- Gmail sends from the account; a plus alias of the same address is kept as From. Outlook's reply comes from the
  mailbox address (Graph's reply can't set a plus alias), so Outlook bots should use a mailbox of their own.
- Existing Google connections must reconnect once to grant `gmail.send`.
