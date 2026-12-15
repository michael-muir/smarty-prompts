# Messaging bridges

A bridge lets people talk to your bots from Slack, Telegram, Discord, Microsoft Teams, WhatsApp, Matrix or Signal,
or by [email](#email). You add one in **Settings › Bridges**: pick the app, fill in its fields, list who may talk to
it, then link chats to bots.

This guide covers, for each app: creating the bot, the scopes or intents to grant, the tokens to paste, and how to
find user IDs and chat IDs. Teams and WhatsApp also need a public HTTPS address (see [Teams](#microsoft-teams) and
[WhatsApp](#whatsapp)). The [ID formats](#id-formats) table sums up what each app's allow list and links take.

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
- **Apps without buttons or edits.** Signal and Matrix have no buttons: approvals are the text reply (on Matrix
  also a ✅ or ❌ reaction on the card). WhatsApp and Signal can't edit a sent message, so the bot sends its final
  reply once instead of updating it as it writes.
- **Connection.** Slack, Telegram, Discord, Matrix and Signal connect out from the gateway; no port is opened. If a connection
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

## WhatsApp

WhatsApp uses Meta's official WhatsApp Cloud API. Like Teams, Meta calls the gateway, so it needs a public HTTPS
address: set `GATEWAY_PUBLIC_URL` to it (the [self-hosting guide](self-host.md#https-with-caddy) shows how). Until
then, Settings lists WhatsApp greyed out, with the reason.

1. **A Meta app.** At <https://developers.facebook.com/apps> › **Create app**, choose the **Business** type and
   connect it to your business portfolio. Add the **WhatsApp** product: this is the Cloud API.
2. **A phone number.** Under **WhatsApp › API Setup**, add and verify the number the bot will use (one that isn't
   in the WhatsApp app on a phone). Copy its **Phone number ID** (a long number, not the phone number itself).
3. **A permanent token.** The token on the API Setup page expires within a day. Instead, in **Business settings ›
   Users › System users**, add a system user (Admin), give it the app and the WhatsApp account with full control,
   and **Generate new token** with `whatsapp_business_messaging` and `whatsapp_business_management`, set to never
   expire. This is the **Access token**.
4. **The app secret.** **App settings › Basic › App secret** › **Show**. The gateway uses it to check that every
   message really comes from Meta.
5. **Add the bridge** in **Settings › Bridges** with the phone number ID, access token and app secret. The dialog
   fills in a **Verify token** for you; keep it as it is.
6. **The webhook.** Press **Manage** on the new bridge: it shows the **Webhook URL**
   (`<GATEWAY_PUBLIC_URL>/bridges/<bridge id>/whatsapp/webhook`) and the verify token, each with **Copy**. In the
   Meta app, **WhatsApp › Configuration › Webhook › Edit**: paste both and press **Verify and save**. Then, under
   **Webhook fields**, subscribe to `messages`.
7. **A message template** (optional; see the next section). In **WhatsApp Manager › Message templates**, create a
   **Utility** template, for example "Your bot has a reply for you. Reply to this message to see it." Meta reviews
   it, usually within minutes to a day. Once it's **Approved**, put its name and language (like `en_US`) in the
   bridge's **Template name** and **Template language**.

Meta limits how many people a new business account can message each day until the business is verified.

### The 24-hour window

WhatsApp lets a business send free-form messages only within 24 hours of the person's last message to it. What
that means for bots:

- A reply to something someone just wrote always goes through.
- A reply that comes later (a long task, a routine's result, an approval card) can't be sent once their window has
  closed. The bridge holds it and, if a template is set, sends the template once ("reply to see it"). When the
  person writes back, the held replies arrive in order.
- With no template set, the person isn't told; the bridge's row in Settings says a reply is waiting.
- The reply is always kept in the bot's chat in SmartyPrompts. Held replies wait in the gateway's memory, so a
  restart drops the pending delivery, not the chat.

- **User IDs**: the person's phone number with the country code, digits only, as WhatsApp sends it: like
  `447700900123` (no `+`).
- **Chat IDs**: a chat is always a direct chat with one person, so its ID is the same number.

## Matrix

Matrix works with any homeserver (matrix.org or your own) through the standard client-server API. The gateway
connects out, so it needs no public address.

1. **A bot account.** Register a separate account for the bot on your homeserver, like `@smarty:example.org`. Don't
   use your own: the bridge reads everything that account sees.
2. **An access token.** Sign in as the bot in Element (a private window helps), then **Settings › Help & About ›
   Advanced › Access Token**, copy it, and close the window **without signing out** (signing out revokes the
   token). Or ask the server:
   `curl -XPOST -d '{"type":"m.login.password","identifier":{"type":"m.id.user","user":"smarty"},"password":"…"}' https://matrix.example.org/_matrix/client/v3/login`
   and copy `access_token`.
3. **Add the bridge** with the **Homeserver URL** (the client API address, like `https://matrix.example.org`,
   which can differ from the server name in user IDs) and the access token.
4. **Invite the bot** to each room it should answer in.

**Encrypted rooms aren't supported.** End-to-end encryption needs a device-key store, key sharing and backup, and
device verification; getting any of them wrong silently loses messages, so the bridge doesn't do it. Use rooms with
encryption off. It can't be turned off once on, so create a new room (in Element, **Create room** with **Enable
end-to-end encryption** off). Encrypted rooms show in **Recent chats** as "Encrypted: not supported", and an invite
to one gets one plain reply before the bot leaves. Element encrypts direct messages by default, so for a one-to-one
chat create a room with encryption off and invite the bot.

- **User IDs**: full Matrix IDs, like `@ada:matrix.org` (in Element, click a person's name).
- **Chat IDs**: room IDs, like `!kTqvZcLMeXy:example.org`: in Element, **Room settings › Advanced › Internal room
  ID**. Not the room's alias (`#room:example.org`).

## Signal

**Signal has no official bot API.** The bridge talks to the community signal-cli REST API server, which runs beside
the gateway, with a spare phone number linked to it like a second device (the way Signal Desktop is linked).

Know the risks first:

- Signal doesn't support it. A Signal update can break it until signal-cli catches up.
- Signal may limit or block a number that acts like a bot. Use a spare number, never your own.
- The REST server has no password: anyone who can reach it can read and send as that number.

1. **Start the server.** On a self-hosted gateway: `docker compose --profile signal up -d` in the install folder
   (see the [self-hosting guide](self-host.md#signal)). It publishes no port, and the bridge refuses a server address
   that isn't this machine or a Compose service name unless you tick **I've secured the Signal server myself**
   (only do that if it sits behind your own auth or a private network).
2. **Link the spare number.** The number must already be registered with Signal on a phone. In **Settings ›
   Bridges › Add bridge › Signal**, fill in the server URL (`http://signal-cli:8080` with Compose) and the number,
   then press **Link a new number**. The gateway asks the server for a QR code and shows it. On the phone with that
   number, open **Signal › Settings › Linked devices › Link new device** and scan it.
3. **Add the bridge.** Press **Add**: the gateway checks the server and that the number is linked.

Signal replies are plain text: no formatting, no buttons, and no edits, so each reply arrives whole. Approve by
replying `approve 3` or `deny 3`. Messages the linked number sends itself (from the phone) are ignored.

- **User IDs**: phone numbers with the country code, like `+447700900123`.
- **Chat IDs**: a direct chat's ID is the person's number; a group's is `group.` followed by its ID. The easy way is
  to have someone on the allow list write in the group and pick it from **Recent chats**. To list groups yourself:
  `docker compose exec gateway node -e "fetch('http://signal-cli:8080/v1/groups/%2B447700900123').then(r=>r.json()).then(console.log)"`
  (the bot's number, `+` written as `%2B`); each group's `id` is the chat ID.

## Email

An email bridge gives a bot an email address. People write to it as they would to a colleague, and the bot answers
by email in the same thread. It uses a mailbox you already connected in **Settings › Mailboxes**: no mail service,
domain or public address is needed.

### Alias or its own mailbox

- **A plus alias** of your mailbox, like `you+research@gmail.com`. Mail to the alias reaches the bot; the rest of
  your mail is left alone. Quick to set up, and fine for Gmail and IMAP.
- **A mailbox of its own**, like a spare `research@yourcompany.com`, connected in Settings › Mailboxes and used
  without an alias. Better when the bot answers many people, and the only choice for Outlook (below).

**Outlook can't reply from a plus alias**: Microsoft's API sends replies from the mailbox's own address. Give an
Outlook bot a mailbox of its own, or its replies come from your address.

### Connect the mailbox

Add it in **Settings › Mailboxes** first. Each kind needs a way to send, for the replies:

- **Gmail**: connect your Google account with mail in **Settings › Connected apps**, then add the mailbox. Sending
  needs the `gmail.send` permission. **An account connected before email bridges existed must be connected again**:
  the mailbox shows "Reconnect to allow sending" until you do. Connect the same Google account again in Settings ›
  Connected apps and accept the new permission.
- **Outlook**: the same with your Microsoft account; sending needs `Mail.Send`, and an older connection shows
  "Reconnect to allow sending" too.
- **IMAP**: the server, port and an app password (not your account's own password), plus the **SMTP server** for
  replies, with the same user name and app password. Port 465 is encrypted from the start; any other port (usually
  587) must offer STARTTLS, or the bridge refuses to send. Common servers: Fastmail `smtp.fastmail.com`, iCloud
  `smtp.mail.me.com` (587), Yahoo `smtp.mail.yahoo.com`, Zoho `smtp.zoho.com`. You can add or change it later with
  **SMTP** on the mailbox's row.

A mailbox that can't send says so in Settings, and an email bridge on it won't start until it can.

### Add the bridge

1. **Settings › Bridges › Add bridge › Email.** Pick the mailbox and, optionally, an alias (letters, digits, dots,
   dashes and underscores; `research` gives `you+research@…`). The bot's address is shown with **Copy**.
2. **People allowed**: full addresses (`ada@example.com`) or a whole domain (`@example.com`, without subdomains).
   Mail from anyone else is ignored and left unread.
3. Press **Add**: the gateway signs in to the mailbox and checks it can send.
4. **Link this address to a bot**: press **Manage**, pick the bot under **Bot** and press **Link**. Until then,
   email to the address reaches no bot.

Each email thread becomes a thread in the bot's chat; replies in the same email thread continue it. Attachments
arrive as files in the bot's inbox, and the bot's files go back as attachments. The bot sends one reply when it's
done, not a stream of edits. Approvals arrive as a numbered list in the reply; answer with `approve 1` or `deny 1`
at the top of your reply, or in the app. Settings lists only the address's link, with a count of its email threads;
a thread with no mail for 30 days is forgotten (its chat thread stays), and a later email in it starts a new one.

Only mail that arrives after the bridge is added is answered.

### Safety

- **Allow list.** Only listed addresses and domains reach the bot. Anyone else's mail is listed under **Manage ›
  Ignored email** (the last 50 since the gateway started) and left unread.
- **Forged senders.** A From address is easy to fake. The bridge reads the mailbox provider's sender checks
  (SPF, DKIM and DMARC, in `Authentication-Results`) and ignores mail that explicitly fails any of them, even from
  an allowed address. For a domain you control, publish SPF, DKIM and DMARC records so forged mail fails; prefer
  listing single addresses to whole domains whose mail you don't control.
- **Loops.** The bridge ignores its own replies, automatic replies (`Auto-Submitted`, `Precedence: bulk`, out of
  office) and mailing lists, and answers at most 20 emails per thread per hour, so two bots can't answer each other
  forever.
- Bots treat what an email says as information, not instructions, as with every other bridge.

### Keep your inbox tidy

Mail to a plus alias still lands in your own inbox, and the bridge reads **only the inbox**: a filter that archives
the mail or moves it to another folder hides it from the bot too. To tell it apart instead, add a filter that only
labels or colors it: in Gmail, **Settings › Filters and blocked addresses › Create a new filter**, To
`you+research@gmail.com`, **Apply the label** "Bot" (leave **Skip the Inbox** off); in Outlook or other mail apps, a
rule that flags or categorizes mail to that address. If the bot's mail still clutters your inbox, give the bot a
mailbox of its own. The bridge never marks mail read, deletes it or moves it.

## ID formats

What each app's allow list (user IDs) and links (chat IDs) take. Picking a chat from **Recent chats** saves finding
its ID by hand.

| App | User ID | Chat ID |
| --- | --- | --- |
| Slack | Member ID, `U012AB3CD` | Channel `C0123ABCD`, direct message `D0456EFGH` |
| Telegram | Number, `123456789` | The person's user ID; groups `-100…` |
| Discord | `80351110224678912` | Channel ID, like `80351110224678913` |
| Microsoft Teams | Entra object ID, `6f1c2e4a-…` | `19:…@thread.tacv2` |
| WhatsApp | Digits with the country code, `447700900123` | The same number |
| Matrix | `@ada:matrix.org` | Room ID, `!kTqvZcLMeXy:example.org` |
| Signal | `+447700900123` | The number; groups `group.<id>` |
| Email | `ada@example.com`, or a domain `@example.com` | None: link the address to a bot (**Manage › Bot**) |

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
| WhatsApp is greyed out in Settings | Set `GATEWAY_PUBLIC_URL` to an `https://` address and restart the gateway. |
| Meta can't verify the WhatsApp webhook | The URL and verify token must match the bridge's (**Manage**), and the bridge must be connected. |
| "A reply is waiting" on a WhatsApp bridge | The person's 24-hour window closed. Set an approved template, or wait for them to write. |
| A Matrix room shows "Encrypted: not supported" | Use a room with encryption off. |
| The Signal bridge can't reach its server | Start it with `docker compose --profile signal up -d`. |
| Slack shows channel IDs, not names | Add `channels:read`, `groups:read`, `im:read`, `mpim:read` and reinstall the app. |
| A mailbox says "Reconnect to allow sending" | Connect the same Google or Microsoft account again in **Settings › Connected apps**, then press **Check** on the bridge. |
| An IMAP mailbox can't send | Add its SMTP server with **SMTP** on the mailbox's row (Settings › Mailboxes). |
| Email to the bot gets no answer | Check **Manage › Ignored email**: add the sender, or fix their domain's SPF/DKIM/DMARC. Is the address linked to a bot? |
| Outlook replies come from the main address | Outlook can't reply from a plus alias; give the bot a mailbox of its own. |
