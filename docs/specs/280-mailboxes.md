# #280 Mailboxes: store, IMAP/Gmail/Outlook sources, emulator

Issue: #280 · Milestone: Phase 9 · Requirements: FR-EML-1, FR-EML-5 (P-EML-1, P-EML-3) · Design: TRD §8 (9-1)

## Goal

A person can connect a mailbox (IMAP with an app password, Gmail or Outlook) that routines will watch (#281). The
gateway checks the sign-in when the mailbox is added, keeps the password or token in the secret store only, and
reads mail through one `MailSource` interface whatever the kind.

## Scope

- In: `server/src/mail/` (store, sources, routes), the `/mailboxes` HTTP routes, a local IMAP emulator, Gmail and
  Graph fixtures, the two new dependencies.
- Out:
  - Gmail and Outlook sign-in (OAuth) itself: #289 and #290. This issue reads the access token their connector
    saves; a `MailTokens` function is the seam they replace (to refresh tokens, for example).
  - The routine trigger, watcher loop wiring, dedupe and rate limits: #281.
  - The Settings › Mailboxes screen: #282.
  - Per-person keys from real accounts: #285. The store takes an owner id on every call; until #285 the routes pass
    one person, `"owner"`.

## Design

**Store** (`mail/store.ts`). A `mailboxes` table in `DATA_DIR/gateway.db` (`node:sqlite`), created with
`CREATE TABLE IF NOT EXISTS` so it doesn't take a step in the account store's migrations (other Phase 9 work changes
those). A row is `{id, ownerId, kind, address, secretRef, host?, port?, username?, createdAt, checkedAt?}`. Every read
and change takes the owner id; another person's mailbox reads as missing.

- IMAP: `secretRef` is `mailbox:<id>`, the secret store account holding the app password.
- Gmail, Outlook: `secretRef` is `connector:<connectorId>`; the token stays where the connector keeps it.

Adding a mailbox checks the sign-in first (20 s limit, ends when the request closes). Only a mailbox that signed in
is saved, and its password is written before the row so no row ever points at nothing. Removing drops the row, then
the password; a password the keychain won't drop is logged by mailbox id only.

**Sources** (`mail/source.ts`, `imap.ts`, `gmail.ts`, `outlook.ts`).

```ts
interface MailSource {
  check(signal): Promise<{ address: string }>;          // sign in, open the inbox
  list(since: number, signal): Promise<MailSummary[]>;  // inbox mail received at or after `since`, oldest first, 50 at most
  fetch(id: string, signal): Promise<MailMessage>;      // one message, parsed
  wait?(signal, ms): Promise<"new" | "timeout">;        // IMAP IDLE when the server offers it
}
function watch(source, { since, signal, onMessage, pollMs? }): Promise<void>
```

`watch` is the one loop: list since the cursor, hand each summary to `onMessage`, then wait with IDLE (`wait`) or
sleep two minutes, until the signal fires. It moves the cursor to the newest date seen; the same message can come
twice at the edge, which #281's Message-ID dedupe absorbs.

- IMAP: `imapflow`, TLS only (`secure: true`; there's no plain or STARTTLS option), logger off, the inbox opened
  read-only so watching never marks mail read. `list` searches by date (IMAP `SINCE` is a day) and drops the older
  ones itself; it fetches only the `Message-ID`, `From`, `Subject` and `Date` headers.
- Gmail: `GET /gmail/v1/users/me/profile`, `messages?q=in:inbox after:<s>`, `messages/<id>?format=metadata`,
  `messages/<id>?format=raw`.
- Outlook: Microsoft Graph `GET /v1.0/me`, `me/mailFolders/inbox/messages?$filter=receivedDateTime ge …`,
  `me/messages/<id>/$value`.
- Each full message is parsed by `mailparser` into `{from, subject, date, text, attachments: [{name, size,
  contentType, content}]}`. HTML-only mail gets its text from the parser's HTML conversion.

All three take an `AbortSignal` on every call; an aborted call closes its IMAP connection or HTTP request.

**Errors and secrets.** Sources throw `MailError` with a fixed, friendly message and a `reason` (`"signin"`,
`"unreachable"`, `"other"`); nothing from the password, token or the server's own text goes into it. The causing
error is logged by mailbox id and its class name only. The HTTP answers never hold `secretRef`, a password or a
token. Nothing here reaches a model.

**Dependencies** (pinned in `server/package.json`):

- `imapflow` 2.12.1: Node has no IMAP client; it is maintained, widely used, ships its types, and supports IDLE and
  TLS options we need.
- `mailparser` 3.14.4: Node has no MIME parser; same author, maintained, handles encodings, HTML-only mail and
  attachments, ships its types.

## Interfaces

Types in `server/src/types.ts`: `MailboxKind`, `Mailbox`, `PublicMailbox` (no `secretRef`), `NewMailbox`,
`MailSummary`, `MailMessage`, `MailAttachment`.

HTTP:

| Route | Answer |
| --- | --- |
| `GET /mailboxes` | `PublicMailbox[]` |
| `POST /mailboxes` `{kind:"imap", address, host, port?, username?, password}` or `{kind:"gmail"\|"outlook", connectorId}` | 201 the mailbox; 400 what's wrong; 502 sign-in failed |
| `POST /mailboxes/:id/check` | 200 the mailbox with its new `checkedAt`; 502 `{error}` |
| `DELETE /mailboxes/:id` | 204 |

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Store keyed by person; add/check/remove routes | `mail.test.ts`: "a person sees only their mailboxes", "the routes add, check and remove an IMAP mailbox" |
| MailSource with IMAP (TLS only), Gmail and Outlook, each taking an AbortSignal | "IMAP lists and fetches over TLS", "IMAP refuses a server without TLS", "Gmail lists and fetches", "Outlook lists and fetches", "an aborted call stops", "watch uses IDLE", "watch polls without IDLE" |
| Credentials only in vault/keychain; none in logs, errors or model context | "a wrong password is refused and never shown", "the password is in the secret store only" |
| Local IMAP emulator and recorded fixtures; offline | `test/emulators/imap/server.ts`, `test/emulators/mail/fixtures/` |
| New deps pinned with the reason | This spec; `server/package.json` |

The Gmail and Graph fixtures are transcribed from Google's and Microsoft's API references, not captured live (no
real mail service is contacted); their `source` field says so.

## Risks and open questions

- IMAP `SINCE` is by day: a busy inbox can return up to a day of mail to filter. `list` caps the fetch at the newest
  200 UIDs since that day.
- The emulator speaks the IMAP subset imapflow uses (LOGIN, EXAMINE, UID SEARCH, UID FETCH of headers and full
  source, IDLE, LOGOUT). The test certificate in `test/emulators/imap/fixtures/` is for 127.0.0.1 and tests only.
