# #357 Settings › Bridges for WhatsApp, Matrix and Signal

Issue: #357 · Milestone: Phase 11 · More chat apps · Requirements: FR-MSG2-8 · Design: [TRD §10](../TRD.md) (11-7)

## Goal

Add WhatsApp, Matrix and Signal bridges from Settings › Bridges without per-app forms: the add dialog takes each
app's fields from `GET /bridges/apps` (#351), and the rows show what these apps need beyond a token: WhatsApp's
webhook URL and verify token, its closed 24-hour windows, Matrix's unsupported encrypted rooms, and Signal's QR link.

## Scope

- In:
  - New calls `listBridgeApps` (`GET /bridges/apps`) and `linkSignal(config)` in contracts, client, IPC and the
    review stub.
  - The add dialog offers the apps the gateway lists (falling back to the four Phase 10 apps on an older gateway).
    Slack, Telegram, Discord and Teams keep their hand-written labels; any other app's fields come from the
    gateway: secret fields are password inputs, plain ones text, with the field's hint and default.
  - A webhook app the gateway can't serve yet (no `https://` `GATEWAY_PUBLIC_URL`) is listed but disabled, with the
    gateway's plain reason next to it.
  - WhatsApp: a field named `verifyToken` is filled with a random token the dialog makes, shown read-only with
    Copy; after adding, the row's details show the bridge's `webhookUrl` with Copy (any app that has one).
  - Signal: "Link a new number" asks the gateway for the QR code (`linkSignal`) and shows it to scan in Signal ›
    Settings › Linked devices, with a note that Signal has no official bot API.
  - Each new app gets a short note on its limits in plain words (FR-MSG2-8).
  - The row shows `status.notice` (a WhatsApp chat whose window closed with no template set) as an attention line.
  - Recent chats marked `encrypted` say "Encrypted: not supported" and have no Link button.
  - Review scenes: the add dialog for WhatsApp and Signal (with the QR code), and a WhatsApp and a Matrix bridge's
    details (webhook URL, notice, encrypted room), dark and light.
- Out (and where it goes instead):
  - The adapters, their fields and the Signal QR proxy route: #352–#354. This issue fixes the route the UI calls
    (below) so #354 can match it.
  - Editing a bridge's plain settings after adding it: Check re-runs with the saved ones. Remove and add again to
    change them; revisit if people ask.
  - Allow-list format checks: the hints say the format; the adapters decide what an ID is.

## Design

### Fields

`fieldsFor(kind, apps)` returns `FormField[]` (`name`, `label`, `secret`, `masked`, `required`, `hint?`,
`placeholder?`, `default?`). For the four Phase 10 apps it maps `SECRET_FIELDS` (all secrets, Teams' IDs shown as
typed); for any other it maps the gateway's `BridgeField`s (`masked = secret`, placeholder = default). The form keeps
every typed value by field name; `bridgeToNew(form, fields)` sends secret fields in `secrets` and plain fields in
`config`, trimmed, leaving out empty optional ones and empty plain ones that have a default (the gateway fills it).
`bridgeProblems(form, fields)` asks for each empty required field without a default.

### Unavailable apps (small additive core change)

The UI can't know the gateway's public URL, so `BridgeApp` gains `unavailable?: string`: `BridgeManager.apps()` sets
it on a webhook app when `GATEWAY_PUBLIC_URL` isn't `https://` ("WhatsApp needs this gateway reachable over HTTPS: set
GATEWAY_PUBLIC_URL to an https:// address."). The dialog disables that app's radio and shows the reason. This is the
only server change; it applies to Teams too, which can't receive messages without it either.

### Verify token

If the app declares a field named `verifyToken` (a plain required setting in #352), the dialog pre-fills it with 32 random hex characters
(`crypto.getRandomValues`) and shows it read-only with Copy, so the owner pastes the same value into Meta. It is sent
like any field (secret or plain, as declared). Without such a field nothing is shown, so the adapter decides.

### Signal QR

`linkSignal(config)` → `POST /bridges/apps/signal/link` with `{config}` (the dialog's server URL and number) →
`{qr: string}`, a `data:image/png;base64,…` URL. The route (behind the gateway token) calls the factory's optional
`linkQr(config, signal)` (#362 implements it for Signal, applying its local-address rule); an app without one is 404.
Signal's `allowRemote` field is a checkbox, "I've secured the Signal server myself", sent as `yes` when ticked. The dialog shows
it as an image with alt text and the steps; a 404 says the gateway can't link Signal numbers yet.

## Interfaces

- `server/src/types.ts`: `BridgeApp.unavailable?: string`. `AdapterFactory.linkQr?`, `BridgeManager.linkQr(kind, config, signal)`,
  route `POST /bridges/apps/:kind/link`.
- `packages/contracts/src/gateway-calls.ts`: `listBridgeApps: { args: []; result: BridgeApp[] }`,
  `linkSignal: { args: [config: Record<string, string>]; result: { qr: string } }`.
- `GatewayClient.listBridgeApps()`, `.linkSignal(config)`; IPC guards for both.
- `packages/ui/src/bridges/bridge-view.ts`: `FormField`, `fieldsFor`, `offeredApps`, `APP_NOTES`, `newVerifyToken`,
  `VERIFY_TOKEN`, `noticeText`; `bridgeProblems` and `bridgeToNew` take the fields.

## Test plan

| Acceptance criterion (from the issue) | Shown by |
| --- | --- |
| WhatsApp fields, webhook URL and verify token to copy; disabled without HTTPS | `bridges.test.ts` "fields come from the gateway for the new apps…", "a verify token field is filled with a fresh token", "apps the gateway can't serve are offered but disabled with its reason"; server `bridge-core-apps.test.ts` "webhook apps are unavailable without an https public URL"; review scenes `bridge-add-whatsapp`, `bridge-whatsapp` |
| Matrix fields; encrypted rooms not supported | "fields come from the gateway…"; "encrypted recent chats are marked not supported"; scene `bridge-matrix` |
| Signal fields, Link a new number shows the QR, no official bot API note | "the new apps' notes say their limits…"; scene `bridge-add-signal`; `app/test/ipc.test.ts` `linkSignal` |
| Tokens are password fields, never echoed; allow-list hints per app | "secret fields are masked, plain ones shown…"; existing "never holds a token" (bridges answers); USER_ID_HINT test |
| WhatsApp rows show a closed 24-hour window | "a status notice shows on the row"; scene `bridge-whatsapp` |
| Keyboard reachable, visible focus; tests in packages/ui | Manual check in the PR: Tab through the dialog with each app, Copy and Link buttons, the disabled radio skipped; reduced motion (no new animation) |

## Risks and open questions

- Field names (`verifyToken`) and the Signal link route are fixed here before the adapters land; #352 and #354 must
  match them, or the dialog shows no verify token / "can't link yet".
- WhatsApp's closed windows show only through `status.notice` (when no template could be sent); a per-chat "window
  closed" flag would need the core to expose held chats in the view.
