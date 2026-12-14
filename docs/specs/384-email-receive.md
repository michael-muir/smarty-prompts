# #384 Email bridge: receive from a connected mailbox

Issue: #384 · Milestone: Phase 13 · Requirements: FR-MAIL-1, FR-MAIL-3 · Design: TRD §12 (13-1)

## Goal

A bot gets an email address in one of its owner's connected mailboxes (#280), with an optional plus alias. Mail sent
to that address reaches the bot through the bridge core, one email thread per chat, with attachments as run files.

## Scope

- In: bridge kind `email`; its factory (fields `mailboxId`, `alias`; owner check); receiving through the
  `MailSource` watch loop, filtered by recipient; the thread's root Message-ID as chat id; quoted text, signature
  and HTML handling; attachments; dedupe by Message-ID; the saved cursor; a bridge-wide link (`*`) so each email
  thread becomes its own thread of the bot's chat.
- Out: allow list by domain, SPF/DKIM/DMARC, loop guard and the ignored-senders log (#386); replies by email, SMTP,
  send scopes (#385); Settings › Bridges "Email" and the guide (#387). Until #385 a reply fails with a logged
  "aren't available yet".

## Design

- `types.ts`: `BRIDGE_KINDS` gains `email`. `MailSummary.to` (To, Cc, Delivered-To, lower case) and
  `MailMessage.html`, `inReplyTo`, `references`, `threadId` (Gmail), `headers` (authentication-results,
  auto-submitted, precedence, list-id; read by #386). `mail/source.ts` fills them; the IMAP, Gmail and Graph lists
  ask for the recipient headers too.
- `mail/text.ts`: `htmlToText` (blocks to lines, `<blockquote>` and Gmail quote blocks dropped, entities decoded) and
  `newPart` (cuts at `On … wrote:`, Outlook's `From:`/`Sent:` block, "Original Message", `-- ` signatures; drops `>`
  lines). `messageText` prefers plain text.
- `bridges/email.ts`: `emailFactory({ mail, ownerKey })`. `check` resolves `mailboxId` through the mailbox store
  with the owner's mailbox key (the same key the mailbox routes use, so a bridge can't name another person's
  mailbox), signs in, and answers with the bot's address (`me+alias@example.com`). The adapter's `connect` runs
  `watch()`; for each summary not already seen and addressed to the bot (summary `to` when the source gives it,
  else the fetched message's), it fetches the message and emits a `message` event: `id` the Message-ID, `chatId`
  the thread root (`References[0]`, else `In-Reply-To`, else its own; a reply to one of the bridge's sent messages
  maps through `state.sent`), `userId` the sender's address, `chatName` the subject, text the new part (a new
  thread's subject first). Attachments are held in memory for `download` (at most 20). A refused sign-in stops the
  bridge (`BridgeAuthError`); other read errors are logged and retried by the loop. Mail is never marked read.
- State (`AdapterHost.state`): `{ since, seen (last 1000 Message-IDs), threads (each thread's last email, 500 at
  most, for #385), sent? }`. `since` starts when the bridge is first connected: older mail isn't answered.
- Core: `AdapterFactory.check` takes the bridge's `ownerId` as a fourth argument. `links.ts` `ANY_CHAT = "*"`: a
  link that routes every chat without one of its own. The sink's `linkThread` dep links a chat that came through it
  to a thread rooted at its first message's entry (`sendMessage` now also returns `entryId`), so the rest of an
  email thread continues in that thread of the bot's chat. Chats routed through `*` aren't listed as recent chats.
- `main.ts` registers `emailFactory` and wires `linkThread` to `BridgeStore.link`. The app's bridge records gain an
  `email` entry so it compiles; its UI is #387.

## Interfaces

- `emailFactory(o: EmailOptions): AdapterFactory`; `botAddress`, `cleanAlias`, `chatOf`, `EMAIL_LIMITS`
  (`canEdit: false`, `buttons: 0`).
- `ANY_CHAT` in `bridges/links.ts`; `SinkDeps.linkThread?(bridgeId, chatId, botId, threadId, chatName?)`.
- `AdapterFactory.check(secrets, signal, config?, ownerId?)`.
- Linking: `PUT /bridges/:id/links/*` with `{ botId }` links the address to a bot.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Kind `email` with `mailboxId` + alias, owner check | `check: only the owner's own mailbox…`, `a refused sign-in stops the bridge…` |
| Recipient filter | `mail to the bot's address becomes messages per thread…` (mail to the bare address is never fetched) |
| Root Message-ID as chat id | same test; `a thread's chat is its root Message-ID…` |
| Quoted text, signatures, HTML | `quoted history, signatures and HTML are reduced to the new part` |
| Attachments as run files | `mail to the bot's address…` (downloaded through the adapter; the sink saves them as before) |
| Dedupe by Message-ID, cursor in state | `mail to the bot's address…` (restart with the saved state hands nothing over twice) |
| Each email thread a thread of the bot's chat | `a bridge-wide link routes every chat; the first message of each starts its own thread` |

## Risks and open questions

- Quote stripping is heuristic; the full email stays in the mailbox.
- Each email thread adds a link to the bridge; links are small, but a busy address grows the list. A later change
  can prune old thread links.
