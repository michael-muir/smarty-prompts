# Messaging bridges

A bridge lets people talk to your bots from Slack, Telegram, Discord or Microsoft Teams. You add one in
**Settings › Bridges**: pick the app, paste its tokens, list who may talk to it, then link chats to bots.

This guide covers, for each app: creating the bot, the scopes or intents to grant, the tokens to paste, and how to
find user IDs and chat IDs. Teams also needs a public HTTPS address (see [Teams](#microsoft-teams)).

## How a bridge behaves

- **Allow list.** Every bridge has a list of the app's user IDs. Messages, button presses and edits from anyone
  else are dropped before a bot or model sees them, and counted as "messages ignored" on the bridge's row. An
  empty list ignores everyone. On a team, only team members can be on a team bridge's list.
- **Links.** A chat (channel, group or direct message) is linked to one bot. A chat that isn't linked gets one
  short reply saying so, and only to people on the allow list. In a linked chat, `@Name` of another bot you can see
  asks that bot instead, as in group chats.
- **Approvals.** When a bot needs approval for a step, the chat shows the card with buttons (and a text fallback:
  reply `approve 3` or `deny 3`). Only someone on the allow list who may answer that run can approve; anyone else
  is refused. A card answered in the app is updated in the chat too. Buttons and numbers survive a gateway
  restart; a card that's no longer waiting (answered, or ended by the restart) says so and loses its buttons.
- **Tokens.** Tokens are kept in the gateway's secret store, never in the bridge's record, a log, an error, the
  transcript or a model's context. Removing a bridge deletes them.
- **Connection.** Slack, Telegram and Discord connect out from the gateway; no port is opened. If a connection
  drops, the bridge tries again (1 s, doubling to a minute). Refused tokens stop the bridge until you press
  **Check**.

## Slack

Slack uses Socket Mode, so the gateway needs no public address.

1. Go to <https://api.slack.com/apps> › **Create New App** › **From scratch**, name it and pick your workspace.
2. **Socket Mode**: turn it on. Create an app-level token with the `connections:write` scope. It starts with
   `xapp-`: this is the **App-level token**.
3. **OAuth & Permissions › Bot Token Scopes**: add `app_mentions:read`, `chat:write`, `channels:history`,
   `groups:history`, `im:history`, `mpim:history`, `files:read`, `files:write`, `users:read`, and, to show
   channel names instead of IDs, `channels:read`, `groups:read`, `im:read`, `mpim:read`.
4. **Event Subscriptions**: turn on, and under **Subscribe to bot events** add `app_mention`, `message.channels`,
   `message.groups`, `message.im`, `message.mpim`.
5. **Interactivity & Shortcuts**: turn on (for approval buttons). With Socket Mode no request URL is needed.
6. **App Home**: under **Show Tabs**, allow people to send messages from the Messages tab (for direct messages).
7. **Install to Workspace**. Copy the **Bot User OAuth Token** (`xoxb-…`): this is the **Bot token**.
8. Invite the bot to each channel it should answer in: `/invite @YourBot`.

A missing scope stops the bridge with Slack's error on its row: add the scope, reinstall the app, then press
**Check**. The four `…:read` scopes for names are the exception: without them the bridge keeps running and shows
channel IDs (it asks again within the hour once you add them and reinstall). Without Socket Mode and the app-level token the bridge can't connect at all.

- **User IDs**: open a person's profile › **⋯** › **Copy member ID** (like `U012AB3CD`).
- **Chat IDs**: open the channel's details; the channel ID (like `C0123ABCD`) is at the bottom. For a direct
  message, open the conversation's details the same way (`D…`).

## Telegram

Telegram uses long polling, so the gateway needs no public address.

1. In Telegram, talk to [@BotFather](https://t.me/BotFather) and send `/newbot`. Pick a name and a user name.
2. BotFather replies with the token (like `123456:ABC-DEF…`): this is the **Bot token**.
3. For groups: send BotFather `/setprivacy`, pick the bot and choose **Disable**, so it sees every message in the
   group, not only commands. (Or make the bot a group admin.)
4. Add the bot to the group, or open a chat with it.
5. If the bot was ever set up with a webhook, remove it (open
   `https://api.telegram.org/bot<token>/deleteWebhook` once): Telegram doesn't hand out updates by polling while a
   webhook is set.

- **User IDs**: numbers like `123456789`. Message [@userinfobot](https://t.me/userinfobot) to get yours, or forward
  someone's message to it to get theirs.
- **Chat IDs**: a direct chat's ID is the person's user ID. A group's ID is negative (supergroups start with
  `-100`); add @userinfobot (or @RawDataBot) to the group briefly to read it.

## Discord

Discord uses the gateway websocket, so the gateway needs no public address.

1. Go to <https://discord.com/developers/applications> › **New Application**.
2. **Bot**: reset and copy the token: this is the **Bot token**. Under **Privileged Gateway Intents**, turn on
   **Message Content Intent**. Without it the bot receives messages with no text.
3. **OAuth2 › URL Generator**: scopes `bot` and `applications.commands`; bot permissions **View Channels**,
   **Send Messages**, **Send Messages in Threads**, **Read Message History**, **Attach Files**. Open the generated
   URL and add the bot to your server.

Links and recent chats show `#channel (Server)`, or the person's name for a direct message. A channel the bot can't
view shows its ID.

- **Developer Mode**: in Discord, **User Settings › Advanced › Developer Mode** on. Then right-click a person ›
  **Copy User ID** for the allow list, and right-click a channel › **Copy Channel ID** for a link.

## Microsoft Teams

Teams works differently from the others: Microsoft calls the gateway, so it needs two things the others don't.

1. **An Azure Bot registration.** In the Azure portal, create an **Azure Bot** resource. Choose
   **Single Tenant** (your organisation only). Under **Configuration**, note the **Microsoft App ID** and the
   **App Tenant ID**; under **Manage Password** (the app registration's **Certificates & secrets**), create a
   **client secret**. The bridge asks for all three: App ID, client secret and Tenant ID.
2. **A public HTTPS address for the gateway.** The gateway must be reachable from the internet over HTTPS, and
   `GATEWAY_PUBLIC_URL` must be set to that address (for example `https://bots.example.com`). A Teams bridge refuses
   to start without it. The [self-hosting guide](self-host.md#https-with-caddy) shows how to put the gateway behind HTTPS.

Then:

3. Add the bridge in **Settings › Bridges** with the App ID, client secret and Tenant ID.
4. In the Azure Bot's **Configuration**, set the **Messaging endpoint** to
   `<GATEWAY_PUBLIC_URL>/bridges/<bridge id>/teams/messages`.
5. Under **Channels**, add **Microsoft Teams**.
6. Make a Teams app package (Developer Portal for Teams › **Apps** › **New app**, add a **Bot** with the App ID,
   scopes **Personal**, **Team** and **Group chat**) and install it for yourself or your team.

The gateway checks every request's Bot Framework signature (issuer, audience = your App ID, Microsoft's published
signing keys) and drops anything else.

- **User IDs**: the allow list takes each person's **Microsoft Entra object ID** (a GUID like
  `6f1c2e4a-…`, sent by Teams as `aadObjectId`). Find it in the Microsoft Entra admin center › **Users** › the
  person › **Object ID**, or in the Azure portal the same way. Anyone can read their own with
  `az ad signed-in-user show --query id`.
- **Files**: the bot can read files people send it, but it can't send files back in Teams; it sends text instead.
- **Chat IDs**: a channel's conversation ID looks like `19:…@thread.tacv2`. It is in the channel's
  **Get link to channel** URL (the part after `/channel/`, URL-decoded).

## Signal

Signal has no official bot API. The bridge talks to a signal-cli REST API server that runs beside the gateway, with
a phone number linked to it like a second device.

1. **Start the server.** On a self-hosted gateway: `docker compose --profile signal up -d` in the install folder
   (see the [self-hosting guide](self-host.md#signal)). The server has no password, so it publishes no port and
   the bridge refuses a server address that isn't this machine or a Compose service name unless you confirm it is
   secured.
2. **Add the bridge** in **Settings › Bridges** with the server URL (`http://signal-cli:8080` with Compose) and the
   number, then link it from your phone: **Signal › Settings › Linked devices › Link new device**, and scan the QR
   code the bridge shows.

- **User IDs**: phone numbers with the country code, like `+15551234567`.
- **Approvals**: Signal has no buttons; reply `approve 3` or `deny 3`.

## Linking chats

In **Settings › Bridges**, press **Manage** on a bridge. Under **Chats**, pick the bot in **Link chats to**. The
easy way: have someone on the allow list write to the bot in the chat (it answers that the chat isn't linked yet),
then open **Manage** again; the chat is listed under **Recent chats**, and **Link** links it. The list lives in the
gateway's memory, so it starts empty after a restart. You can also type the chat ID and an optional name and press
**Link**. Linking a chat that is already linked moves it to the bot you pick. **Unlink** stops
the bot answering there; the chat then gets the "not linked" reply.

## Troubleshooting

| What you see | What to do |
| --- | --- |
| Adding fails with "refused" | The token is wrong or revoked. Copy it again from the app. |
| "Trying again in … s" | The connection dropped or the app asked to slow down; it reconnects by itself. |
| Messages get no answer and "messages ignored" goes up | The sender isn't on the allow list. Add their user ID. |
| "This chat isn't linked to a bot yet" | Link the chat under **Manage › Chats**. |
| Teams says it can't start | Set `GATEWAY_PUBLIC_URL` to an HTTPS address and check the messaging endpoint. |
| The bot sees only commands in a Telegram group | Turn privacy mode off with BotFather (`/setprivacy`). |
| The Discord bot sees empty messages | Turn on **Message Content Intent**. |
