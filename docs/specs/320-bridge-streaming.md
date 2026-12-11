# #320 Bridge streaming replies and message mapping

Issue: #320 · Milestone: Phase 10 · Messaging bridges · Requirements: FR-MSG-4, FR-MSG-5 · Design:
[TRD §9](../TRD.md) (10-3), on [#318](318-bridge-core.md) and [#319](319-bridge-access.md)

## Goal

A bridged message's answer streams back into the chat as one message, edited as it grows; text and files map
both ways; the user entry says who sent it, in the app and on the team.

## Scope

- In: `server/src/bridges/markup.ts` (pure mapping per app), `stream.ts` (the streamed reply),
  `workspace.ts` (finding a linked file), the sink rewritten to stream and to take files, an optional
  `download` on the adapter, `via` metadata on user entries, a `sendMessage` option for both, tests.
- Out: approvals in the chat (#321); each app's upload and download calls (#322–#325, which implement
  `download` and `OutMessage.files`); edits and deletes of a person's message after it was sent (ignored, as in
  the app's own chat: a sent message is final).

## Design

- **Mapping** (`markup.ts`, pure): `toMarkup(kind, md)` — Telegram HTML (`b i s code pre a`, the rest escaped),
  Slack mrkdwn (`*b* _i_ ~s~ <url|text>`, `& < >` escaped), Discord and Teams Markdown as is. Code spans and
  blocks are never converted. `fromApp(kind, text)` maps back: Slack `<url|text>` links and `<@U|name>`
  mentions, Teams `<at>` mentions and HTML, entities unescaped. `splitText(text, limit)` cuts at a paragraph,
  line or word break near the limit, closing and reopening a code block it cuts. Adapters call `toMarkup` on
  `OutMessage.text` and `fromApp` on what they receive (the core works in Markdown); the core splits by the
  adapter's `limits.textLength` before sending, so a piece is always within the app's limit in Markdown.
- **Streaming** (`ReplyStream`): the sink subscribes to the bot's transcript before starting the run (its first
  entries are written while it starts), keeps the run's entries, and on each change schedules a flush no sooner
  than `max(1 s, limits.editIntervalMs)` after the last post. Adapters set 1.5 s for Telegram and Discord. The
  first flush posts the message; later ones edit it. The text is the run's assistant text joined, its errors,
  and a "_Working…_" line while a tool runs (tool and status entries are not separate messages). While
  streaming, an over-long reply shows its start; when the run ends the final text is split: the first piece
  edits the message (after the same pause), the rest are posted. An app with `canEdit: false` gets the final
  reply only; an edit that fails (other than a rate limit, which the outbound queue retries) stops streaming
  and the final reply is posted as a new message. A run with nothing to say posts "(No reply.)".
- **Files in** (FR-MSG-4): each `BridgeFile` up to `min(20 MB, limits.fileBytes)` is fetched with
  `reply.download` (through the paced queue) and written to `inbox/<safe name>` in the bot's workspace before
  the run, through the gateway's existing run-file path (`launch({files})`, as email attachments do). The
  message gets an "Attached: inbox/…" line per file. A larger file, an app without `download`, or a failed
  fetch gets a short reply and is left out. Download errors are logged only when they are our own
  `BridgeError`s, since a library's error may quote a file URL that holds the token.
- **Files out**: a reply's Markdown links to relative paths (`[report](out/report.pdf)`, `![chart](a.png)`)
  that exist in the bot's workspace are attached to the last piece (`OutMessage.files`); one over the limit
  gets a "(… is too big to send here.)" note. Web links, absolute paths and `..` are ignored; the lookup
  resolves inside the workspace folder only.
- **Who sent it**: the user entry carries `authorId` (#319) and `via: {bridgeId, kind, userId, userName?}`,
  the app's own id as metadata. `via` is never used for access.

## Interfaces

- `types.ts`: `BridgeSender`; `user_message.via?: BridgeSender`.
- `Gateway.sendMessage(..., authorId?, extra?: {files?, via?})` — a new optional last parameter.
- `BridgeAdapter.download?(file, signal): Promise<Uint8Array>` — optional, backward compatible; `Replier.download?`.
- `SinkDeps`: `sendMessage(...)` now resolves `{runId, done}` and takes `extra`; new `subscribe`,
  `workspaceFile?`, `minEditMs?`.
- `markup.ts`: `toMarkup`, `toTelegramHtml`, `toSlack`, `toDiscord`, `toTeams`, `fromApp`, `splitText`,
  `linkedFiles`, `safeFileName`. `stream.ts`: `ReplyStream`, `replyText`, `MIN_EDIT_MS`, `MAX_FILE_BYTES`.

## Test plan

`server/test/bridge-replies.test.ts`, offline; the last test uses the real gateway and the `fake` provider.

| Acceptance criterion | Shown by |
| --- | --- |
| Pure inbound/outbound mapping per app, markup conversion, splits at each app's limit | "Markdown converts to each app's markup…", "what people write maps back…", "long replies split at the app's limit…", "a reply longer than the limit ends as several messages…" |
| Files and images both ways; over-limit files refused with a reply | "files a reply links to are sent with it…", "workspace files are found only inside the workspace", the end-to-end test (a file saved to the inbox, a big one refused) |
| Edit at most once per second (1.5 s Telegram/Discord) with a final edit; final-only fallback where edits fail | "a streamed reply posts once, edits at most once per interval…", "…an app that can't edit gets the final reply only", "when edits start failing the final reply is posted on its own…" |
| User entries carry authorId; platform user ID kept as metadata | the end-to-end test (`authorId` and `via` on the entry) |
| Tests offline with the fake provider | the end-to-end test |

## Risks and open questions

- Telegram counts its 4,096 limit after parsing the HTML, Slack and Discord count the raw text; splitting the
  Markdown at the limit fits all of them except where conversion lengthens text (Slack's `&amp;`). An adapter
  that sees a too-long piece can split its converted text again with `splitText`.
- Inbox files keep their names; a later file with the same name replaces an earlier one.
- Outbound files rely on the reply linking them; a bot that writes a file without linking it sends nothing.
