# #354 Signal bridge (signal-cli REST API)

Issue: #354 · Milestone: Phase 11 · More chat apps · Requirements: FR-MSG2-5, FR-MSG2-6 · Design:
[TRD §10](../TRD.md#10-phase-11-design) (11-4) · Builds on: [#351](351-bridge-core-apps.md)

## Goal

A bot answers in Signal, through a phone number linked (like a second device) to a signal-cli REST API server the
owner runs beside the gateway (the compose service is #355). Signal has no official bot API.

## Scope

- In: `server/src/bridges/signal.ts` (factory, adapter, URL guard, QR link helper), its registration in `main.ts`,
  a fake signal-cli REST server in `server/test/fakes/signal.ts`, `server/test/bridge-signal.test.ts`.
- Out (and where it goes instead):
  - The compose service and its docs: #355.
  - The Settings fields and the QR step on screen, and the route that serves the QR code: #357 (UI). This issue
    gives it `signalFactory().linkQr(config, signal)`; the core's routes aren't touched here (they're shared by the
    parallel Phase 11 work). The route is one line on top of it: `GET /bridges/signal/qrcode?serverUrl=…`
    answering `image/png`, behind the gateway token.
  - The guide (`docs/bridges.md`): #358.
  - Styled text (Signal's `text_mode: "styled"`): replies go as plain text; Markdown marks show as typed.
  - Reactions, stickers, voice notes as audio, stories: ignored.

## Design

Config only, no secrets (`secretNames: []`), declared as `fields`:

| Field | Kind | Notes |
| --- | --- | --- |
| `serverUrl` | plain, optional | default `http://signal-cli:8080` |
| `number` | plain, required | E.164, spaces, dashes and brackets stripped |
| `allowRemote` | plain, optional | `yes` lets a server URL that isn't private be used |

**URL guard.** The REST server has no auth: whoever reaches it reads and sends as the number. `serverUrl(config)`
accepts `http(s)` URLs whose host is loopback (`localhost`, `*.localhost`, `127.0.0.0/8`, `::1`) or a single-label
name (a compose service), and refuses anything else unless `allowRemote` is `yes` ("I've secured this"). It runs in
`check`, `linkQr` and every call the adapter makes, so a bridge saved before the guard can't reach a remote server
either. Fields have no checkbox type, so the override is a plain field; #357 can render it as one.

**Check.** `GET /v1/about` must say `mode: "json-rpc"` (else "Set MODE=json-rpc"), and `GET /v1/accounts` must list
the number (else `BridgeAuthError`: "isn't linked yet; link it with the QR code"). The account shown is the number.

**Link.** `linkQr` proxies `GET /v1/qrcodelink?device_name=SmartyPrompts` and returns the PNG bytes.

**Receive.** `connect` opens Node's `WebSocket` on `ws(s)://…/v1/receive/{number}` and emits `ready` on open. Each
text frame is an envelope; `toInbound(msg, self)` maps it:

- dropped: anything from the linked number itself, any `syncMessage` (what the owner's phone sent), envelopes with
  no data message (receipts, typing), data messages with no text and no attachments (reactions, stickers);
- `dataMessage` → `message`; `editMessage` → `edit`; `dataMessage.remoteDelete` → `delete`;
- ids: a message is `<sender>:<sent timestamp>` (dedupe by sender + timestamp); an edit `<sender>:<target>@<at>`;
- chat: the sender's number for a direct message, `group.<base64(groupId)>` (the REST API's own group id) for a
  group; `userId` is `sourceNumber` (E.164, matching allow lists), else the UUID when the sender hides the number;
- mentions: the U+FFFC placeholders become `@Name`, so the core's bot-name matching works;
- attachments become `BridgeFile`s; `download` fetches `GET /v1/attachments/{id}`.

The socket closing resolves `connect` (the core reconnects with backoff); a socket that never opened rejects with
"Couldn't reach the Signal server". Abort closes it at once.

**Send.** `POST /v2/send` `{number, recipients: [chatId], message, text_mode: "normal", base64_attachments?}`.
Files are read from the workspace path the core gives and sent as `data:<type>;filename=<name>;base64,…`, refused
over 50 MB (Signal's cap is 100 MB, but the whole body is one JSON document). The ref is `<number>:<timestamp>`.
429/413 → `RetryAfterError` (Retry-After, else 5 s); other refusals → `BridgeError` with signal-cli's short reason.

**Limits.** `{textLength: 2000, canEdit: false, buttons: 0, fileBytes: 50 MB}`. The core splits text at 2,000,
posts the reply once when done (no edits; `edit` throws), and `fitButtons` drops buttons, so approval cards go out
with their `Reply approve N or deny N.` line and are answered by text.

**Typing.** When a message arrives from someone on the bridge's allow list, `PUT /v1/typing-indicator/{number}`
`{recipient}` starts "typing…", refreshed every 10 s (Signal lets it lapse at about 15 s) until the next send to
that chat (`DELETE` then), two minutes, or the connection ending. Failures are logged, never fatal. The allow list
is the one the adapter was created with; an edit to it takes effect on the next restart of the bridge, which only
affects who sees "typing…", never who the bot answers (the core decides that).

**Chat names.** `chatInfo` answers groups from `GET /v1/groups/{number}` (`name`); a direct chat's name is the
sender's profile name, carried on each message as `chatName`.

## Interfaces

```ts
// server/src/bridges/signal.ts
export const SIGNAL_DEFAULT_URL = "http://signal-cli:8080";
export const SIGNAL_LIMITS: BridgeLimits;
export const SIGNAL_FIELDS: readonly BridgeField[];
export interface SignalFactory extends AdapterFactory {
  linkQr(config: Readonly<Record<string, string>>, signal: AbortSignal, deviceName?: string): Promise<Uint8Array>;
}
export function signalFactory(opts?: { fetch?; typingRefreshMs?; typingMaxMs? }): SignalFactory;
export function serverUrl(config): string;          // the guarded base URL, no trailing slash
export function isPrivateHost(hostname: string): boolean;
export function signalConfig(config): { serverUrl: string; number: string };
export function toInbound(msg: unknown, self: string): BridgeEvent | undefined;
```

`main.ts`: `signalFactory()` joins the factories list. No core file changes.

## Test plan

| Acceptance criterion (from the issue) | Shown by (`server/test/bridge-signal.test.ts`) |
| --- | --- |
| Settings: server URL (default) and number; check via `/v1/about` and `/v1/accounts` | "the factory declares its fields…", "check: the server must be in json-rpc mode and have the number linked", "check: an unreachable server is a plain error" |
| Link from Settings: the gateway proxies `/v1/qrcodelink` | "linking: the QR code comes from the server's /v1/qrcodelink…" (the route and screen: #357) |
| Receive over the json-rpc websocket; DMs and groups; dedupe by sender + timestamp | "receive: the websocket's direct and group messages become events…", "event mapping: dedupe ids are sender + timestamp…" |
| Send with `/v2/send` (text, base64 attachments, split at 2,000); typing; no edits | "send: /v2/send with text and base64 attachments…", "limits: 2,000 characters, no edits, no buttons…", "typing: an allowed person's message starts the indicator…" |
| Approvals by text only | "limits: … approval cards go out as their approve N / deny N line" |
| Sync messages ignored | "receive: … the linked number's own are ignored", "event mapping …" (own number without a sync wrapper) |
| Non-local URL refused unless overridden | "a server URL off this machine or the compose network is refused unless…", and `linkQr` refusing a remote URL |
| Fake REST server tests, offline | All of the above use `server/test/fakes/signal.ts` on 127.0.0.1 |

Other tests: chat names from `/v1/groups`, attachment download and a 404, rate limit → `RetryAfterError`, abort
closing the socket within a second, the server closing the socket ending `connect`, a refused socket.

## Risks and open questions

- signal-cli's REST server is community software with no auth; the guard and the compose service publishing no port
  (#355) are the defence. The `allowRemote` override is the owner's call.
- The QR route isn't wired here (core files are shared by the parallel Phase 11 work); #357 adds it on `linkQr`.
- `sourceNumber` can be absent when a sender hides their number; such people are identified by UUID and must be
  allowed by UUID.
