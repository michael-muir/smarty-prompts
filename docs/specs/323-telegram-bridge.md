# #323 Telegram bridge (long polling)

Issue: #323 · Milestone: Phase 10 · Requirements: FR-MSG-2 (and the Telegram parts of FR-MSG-4, FR-MSG-6,
FR-MSG-9) · Design: [TRD §9](../TRD.md) (10-6) · Builds on: [#318 bridge core](318-bridge-core.md)

## Goal

Talk to a bot from Telegram with no public URL: the gateway long-polls the Bot API for updates and replies,
edits, shows inline buttons and sends files through it.

## Scope

- In: `server/src/bridges/telegram.ts` (`TelegramAdapter`, `telegramFactory`, pure `telegramInbound`,
  `telegramKeyboard`, `escapeTelegram`); one line registering `telegramFactory()` in `main.ts`; a fake Bot API
  (`server/test/fakes/telegram.ts`); `server/test/bridge-telegram.test.ts`.
- Out, and where it goes:
  - Markdown → Telegram HTML and splitting at 4,096 characters: #320's `toMarkup`. Until then the text is sent in
    HTML parse mode with only `&`, `<` and `>` escaped, so any text is accepted and shown as written.
  - Rendering approval cards into buttons, and what a press does: #321. This adapter posts `OutMessage.buttons`
    as an inline keyboard and turns presses into `button` events.
  - Downloading inbound files (`getFile`) into the bot's inbox: #320. Inbound `files` carry Telegram's file id,
    name, size and type.
  - Setup steps (BotFather, privacy mode, finding user ids): #327.

## Design

- **Secret**: `botToken`. `check` calls `getMe`; the account is `@username`.
- **connect**: a loop of `getUpdates` (`allowed_updates`: message, edited_message, callback_query). The first poll
  uses `timeout: 0` so `ready` comes at once; the rest wait 50 s. Each update is handed over, then the offset
  moves past it; the next poll's `offset` confirms it to Telegram. Telegram keeps that position itself, so a new
  adapter (gateway restart, re-check) starts at the first unconfirmed update, and anything handed over but not
  confirmed comes again with the same ids, which the core's dedupe drops. The offset also stays on the instance
  between `connect` calls. Abort cancels the waiting request through the fetch signal and resolves.
- **Inbound** (`telegramInbound`, pure): `message` → `message` (`id` = message id, text or caption, the largest
  photo size plus document, video, audio and voice as files, `replyThread` = the forum topic id); service
  messages with no text or file are skipped. `edited_message` → `edit` (`id` = `<messageId>@<edit_date>`).
  `callback_query` → `button` (`id` = the query id, `payload` = `callback_data`), and the adapter calls
  `answerCallbackQuery` at once so the person's spinner stops. Telegram has no delete updates for bots. Senders
  with `is_bot` are skipped.
- **Outbound**: `sendMessage` with `parse_mode: "HTML"`, `message_thread_id` from `replyThread`, and an inline
  keyboard (one row; `callback_data` ≤ 64 bytes, longer is a `BridgeError`). `editMessageText` always sends
  `reply_markup`, empty when the new message has no buttons, so an answered approval loses them; "message is not
  modified" is ignored. Files are checked against 20 MB (FR-MSG-4) before anything is posted, then sent after the
  text as multipart: `.jpg/.jpeg/.png/.gif/.webp` up to 10 MB with `sendPhoto`, everything else `sendDocument`.
- **Errors**: 429 → `RetryAfterError(parameters.retry_after)`; 401 and 404 (wrong or malformed token) →
  `BridgeAuthError`; 409 (a webhook is set, or another program polls) → a `BridgeError` saying so; anything else
  → `BridgeError` with Telegram's description. The token is only in the request address, never in a message.
- **Limits**: 4,096 characters, an edit at most every 1.5 s (FR-MSG-5), edits allowed, files up to 20 MB.

## Interfaces

```ts
export function telegramFactory(opts?: { apiBase?: string; fetch?: typeof fetch; pollSeconds?: number }): AdapterFactory;
export class TelegramAdapter implements BridgeAdapter { get position(): number | undefined }
export function telegramInbound(update: Record<string, unknown>): BridgeInput[];
export function telegramKeyboard(message: OutMessage): Record<string, unknown>;
export function escapeTelegram(text: string): string;
export const TELEGRAM_LIMITS: BridgeLimits;
export const POLL_SECONDS = 50;
```

No core interface changes; no new dependencies.

## Test plan

All in `server/test/bridge-telegram.test.ts`, offline, against `server/test/fakes/telegram.ts`.

| Acceptance criterion (from the issue) | Shown by |
| --- | --- |
| getUpdates long polling with offset; resumes without duplicates | "long polling: ready after the first poll…", "resume: a new adapter starts after the confirmed updates…", "through the core…" |
| sendMessage/editMessageText (HTML), inline keyboard approvals with answerCallbackQuery, documents and photos | "send posts HTML-escaped text with an inline keyboard…", "long polling…" (press answered), "files go after the text…" |
| retry_after honoured; abort stops polling promptly | "retry_after ends polling with a retry-after…", "send and edit map 429…", "abort stops a waiting long poll at once" |
| Fake Bot API tests, offline | this file; `package.json` files unchanged |

Other tests: bots and service messages skipped; 409 conflict and refused tokens said plainly; no token in errors
or the bridge view; strangers dropped by the core.

## Risks and open questions

- A bot with a webhook set can't be polled. The adapter says so instead of deleting the webhook, since that would
  change the bot's setup for whatever else uses it.
- In groups, a bot with privacy mode on (BotFather's default) only sees commands and replies to it; the setup guide
  (#327) says to turn it off or make the bot an admin.
