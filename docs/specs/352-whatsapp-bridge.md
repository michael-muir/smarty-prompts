# #352 WhatsApp bridge (Cloud API, webhook)

Issue: #352 · Milestone: Phase 11 · More chat apps · Requirements: FR-MSG2-2, FR-MSG2-3 · Design:
[TRD §10](../TRD.md#10-phase-11-design) (11-2), on the contracts of [#351](351-bridge-core-apps.md)

## Goal

A bot answers in WhatsApp through Meta's official WhatsApp Cloud API, within WhatsApp's 24-hour window, using only
the bridge core's #351 contracts.

## Scope

- In: `server/src/bridges/whatsapp.ts` (factory and adapter), `server/test/fakes/whatsapp.ts` (fake Graph API),
  `server/test/bridge-whatsapp.test.ts`, one factory in `server/src/main.ts`.
- Out: the add dialog, webhook URL and verify token display (#357); the guide (#358); group chats (Cloud API bots
  have none); template variables (the template is sent as approved, without parameters).

## Design

- **Graph API** at `https://graph.facebook.com/v23.0` (`GRAPH_API`, one constant), with the access token as a
  bearer token.
- **Fields**: `phoneNumberId` (plain, required), `accessToken` and `appSecret` (secrets, required), `verifyToken`
  (plain, required: the phrase pasted into Meta's "Verify token"; the add dialog (#357) can pre-fill a random one
  and shows it again beside `webhookUrl`), `template` (plain, optional) and `templateLanguage` (plain, default
  `en_US`). The verify token is a plain setting rather than a secret because Settings must show it again, and it
  only guards the set-up handshake; every POST is authenticated by the app secret.
- **Public URL**: `check` and `connect` refuse without an `https` `GATEWAY_PUBLIC_URL` with a plain message;
  `connect` throws `BridgeAuthError`, so it doesn't retry.
- **Check**: `GET /{phone-number-id}?fields=display_phone_number,verified_name` gives the account
  ("Name (+1 555…)").
- **Webhook** (`webhook: true`): GET answers `hub.challenge` as text when `hub.mode=subscribe` and
  `hub.verify_token` matches (constant time), else 403. POST: `X-Hub-Signature-256` must equal `sha256=` +
  HMAC-SHA256(raw body, app secret), compared with `timingSafeEqual` before the body is parsed, else 401. Then
  `entry[].changes[].value.messages[]` for this phone number ID map to events: `text`; `image`, `document`,
  `audio`, `video` and `sticker` as files (captions as text); `interactive.button_reply` and template `button`
  replies as button events. Statuses and other numbers' messages are ignored. Verified POSTs answer 200, so Meta
  doesn't resend them.
- **Chat ID** is the sender's `wa_id`, as is the user ID; the user name comes from `contacts[].profile.name`.
- **The 24-hour window**: `host.state` holds `{ lastIn: { [wa_id]: ms } }`, written before `onEvent` for each
  inbound message or press (so the core's release of held replies finds the window open), pruned of entries older
  than 24 h and capped at 1,000 chats. `send` throws `WindowClosedError` when the chat's last inbound is older than
  24 h or unknown, and maps Graph error 131047 (re-engagement required) to it too. `windowNotice` sends the
  configured template; without one it throws a `BridgeError` ("Set a message template…"), which the core shows as
  the bridge's notice. Free-form text is never sent outside the window.
- **While working**: each inbound message is marked read with a typing indicator (`status: "read"`,
  `typing_indicator: {type: "text"}`), best effort (logged on failure).
- **Out**: text through `toWhatsApp` (`**b**` → `*b*`, `~~s~~` → `~s~`, headings to bold lines). With buttons and a
  body within the 1,024-character interactive limit: an interactive `button` message; otherwise plain text (the
  approval card's `approve N` line still works). Files: `POST /{phone-number-id}/media` (multipart), then a message
  carrying the media ID; JPEG and PNG images up to 5 MB as `image`, everything else as `document` with its name.
- **Download**: `GET /{media-id}` gives a short-lived URL, fetched with the bearer token.
- **Errors**: HTTP 429 or codes 4, 80007, 130429, 131056 → `RetryAfterError` (the `Retry-After` header, else 6 s
  for 131056 and 1 s otherwise); code 190 or HTTP 401 → `BridgeAuthError`; else `BridgeError` with Meta's message.
- **Limits**: `textLength 4096`, `canEdit false`, `fileBytes 20 MB`, `buttons 3`, `buttonTitle 20`. With no edits
  the core sends one final reply per turn; `edit` throws if called.

## Interfaces

`whatsappFactory(opts: WhatsAppOptions): AdapterFactory` (`publicUrl`, `apiBase?`, `fetch?`, `now?`),
`WhatsAppAdapter`, `whatsappInbound(body, phoneNumberId)`, `whatsappSignature(body, appSecret)`, `toWhatsApp(md)`,
`GRAPH_API`, `WHATSAPP_LIMITS`, `WINDOW_MS`, `NEEDS_TEMPLATE`. Fake: `startFakeWhatsApp()`.

## Test plan

| Acceptance criterion | Shown by (`bridge-whatsapp.test.ts`) |
| --- | --- |
| Refuses without an https `GATEWAY_PUBLIC_URL`; webhook URL and verify token | "refuses to check or connect without an https public URL"; "declares its fields and receives at the shared webhook" |
| GET handshake; POST signature, constant time | "GET verification answers the challenge only with the right verify token"; "POSTs are refused unless X-Hub-Signature-256 matches the raw body" |
| Text, images, documents in; text out split at 4,096; media out and in | "text, images, documents and button replies map to events"; "through the manager: a long reply is split at 4,096"; "files go up to /media, then out by id"; "downloads resolve the media id, fetched with the token" |
| Reply buttons (max 3, at most 20 characters), `approve N` fallback | "buttons go out as interactive reply buttons; a long body goes as text" and the limits test |
| No edits; read receipt and typing indicator | "limits: no edits, 3 buttons of 20; inbound messages are marked read with typing" |
| 24-hour window, template only, notice without template | "outside 24 hours send refuses and only the template goes out"; "without a template windowNotice throws the notice"; "through the manager: a held reply goes out when the person writes again" |
| Credential check; 429 and throughput errors | "check names the number; a refused token is an auth error"; "429, 130429 and 131056 become RetryAfterError, 131047 a closed window" |
| Fake Cloud API and signed webhook tests, offline | `test/fakes/whatsapp.ts`; every test runs against 127.0.0.1 |

## Risks and open questions

- The verify token is a plain setting (see Design), where the TRD lists it as a secret; owner to confirm.
- The Graph API version is pinned (v23.0); bump it in one place.
- The window is tracked from what reaches the gateway: a message sent while the gateway was down doesn't open it.
