# #326 UI: Settings › Bridges

Issue: #326 · Milestone: Phase 10 · Messaging bridges · Requirements: FR-MSG-1, FR-MSG-3, FR-MSG-7, FR-MSG-8 ·
Design: [TRD §9](../TRD.md) (10-9) · Builds on #318 (the `/bridges` routes and `PublicBridge`)

## Goal

A person adds a Slack, Telegram, Discord or Teams bridge in Settings, sees whether it is connected and how many
messages it dropped, edits who may talk to it, links chats to bots, and sees in a bot's chat where it is bridged.

## Scope

- In: the gateway calls (contracts, client, Electron IPC checks); Settings › Bridges; the add dialog per app; the
  allow list editor; chat links; the chat header line; review scenes.
- Out, and where it goes:
  - The share switch's call. The #318 `PATCH /bridges/:id` takes `{name?, allow?}` only; team sharing is #319.
    The page already shows the switch's row to team owners and admins through an `onShare` hook; until #319 adds
    the route (and a `setBridgeShared` call), the hook is not passed and no switch is shown.
  - The secret names each adapter asks for are set by #322–#325. The dialog sends the names below; an adapter
    with other names would refuse the bridge as missing a secret, so they must match (named in each PR).
  - Picking a chat from a list. The core has no list of chats that wrote to an unlinked bridge, so a link is made
    by its chat ID (the guide, #327, says where each app shows it).

## Design

**Calls** (`packages/contracts/src/gateway-calls.ts`, client, IPC): `listBridges`, `addBridge(NewBridge)`,
`updateBridge(id, {name?, allow?})`, `checkBridge(id)`, `removeBridge(id)`, `linkBridgeChat(id, chatId, {botId,
threadId?, chatName?})`, `unlinkBridgeChat(id, chatId)`. Tokens go only in `addBridge`; no answer holds one.

**Secret names** (`bridges/bridge-view.ts`):

| App | Fields |
| --- | --- |
| Slack | `botToken` (xoxb-…), `appToken` (xapp-…, Socket Mode) |
| Telegram | `botToken` (from BotFather) |
| Discord | `botToken` |
| Teams | `appId`, `appPassword` (client secret), `tenantId`; allow-list IDs are Entra object IDs (`aadObjectId`) |

**Settings › Bridges** (`settings/BridgesPage.tsx`, after Mailboxes). An intro line, an "Add bridge" button, then
one row per bridge: the app's icon, its name, and "Slack · @smarty · Connected · 3 messages ignored" (or the
status's error, or "Trying again in 20 s"). Each row has Manage (shows the details below the row), Check and
Remove (asks first). Details:

- **Who can talk to it**: the allow list as removable chips, an input with Add (Enter adds), and Save. An empty
  list says "Nobody yet: the bridge ignores everyone."
- **Chats**: each link as "chat name (id) → bot" with Unlink; a form with Chat ID, a name (optional) and a bot
  select, and Link. Linking a chat again replaces its link, as the route does.
- **Share with the team** (when the hook is passed and `showsShareSwitch`): the `Switch`.

**Add bridge dialog** (`bridges/BridgeDialog.tsx`): app as four radio buttons, a name, that app's token fields
(password inputs), and "People allowed" (user IDs, comma or new line separated). Teams shows a note: it needs an
Azure Bot registration and the gateway reachable at `GATEWAY_PUBLIC_URL` over HTTPS, with the messaging endpoint
to give Azure. A hint names the setup guide (`docs/bridges.md`). Add waits for the gateway's credentials check
and shows its error in the dialog.

**Chat header**: under the bot's name, "In Slack · Telegram" when any visible bridge links a chat to the bot.

Everything uses existing tokens and classes (connector rows and inputs, `Switch`, `Select`, `ConfirmDialog`); no
new colours. Dialogs keep focus inside and give it back to their opener; every control has a visible focus state;
nothing new animates.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Add, check and remove a bridge per app, with status and dropped count | `packages/ui/test/bridges.test.ts` (fields per app, problems, input built, status lines); review scenes `settings-bridges`, `bridge-add`; manual check in the PR |
| Allow list editor, links from chats to bots, share switch | `bridges.test.ts` (allow parsing, link lines); scene `bridge-manage`; share switch hook named above |
| Teams option explains the public URL and Azure Bot needs | scene `bridge-add-teams`; `bridges.test.ts` (Teams note) |
| Chat header shows where a bot is bridged | `bridges.test.ts` (`bridgedApps`); scene `chat-bridged` |
| Keyboard and focus states; review screenshots | review captures in dark and light; manual keyboard pass written in the PR |

IPC checks: `app/test/ipc.test.ts` gains the bridge calls.

## Risks and open questions

- Secret names must match #322–#325 (above).
- Linking by chat ID is less friendly than picking from recent chats; a "recent unlinked chats" list from the core
  would remove that step.
