# SmartyPrompts: Product Requirements (PRD)

Status: draft for Phase 7 · Owner: project owner · Last updated: 2026-12-01

Companion documents: [SRD](SRD.md) (system requirements) and [TRD](TRD.md) (technical design). Requirement IDs
here (`P-…`) are traced in the SRD (`FR-…`, `NFR-…`) and implemented per the TRD.

## 1. Summary

SmartyPrompts gives people always-on AI teammates ("bots"). Each bot has a face, a chat, its own computer,
routines, connected apps and a vault, and it acts only with the person's approval. Version 0.4.0 is a desktop
app (Windows, macOS, Linux) with a local gateway.

Phase 7 makes it **one product on every device and any backend**:

- desktop, web, iPhone/iPad and Android, all talking to the same gateway;
- any model (through one agent runtime), any sandbox, any integrations provider;
- nothing required from a third-party service: a fully local setup works end to end;
- verified on every platform with emulators, screenshots and computer use.

## 2. Product principles

1. **It feels like Grok Bot.** Layout, motion, tone and the way cards, the bot panel and the computer behave
   follow Grok Bot. New features take the pattern Grok Bot uses for the nearest thing.
2. **No visual overhaul.** The 0.4.0 interface is close to final. Phase 7 adds screens and adapts layouts; it
   does not restyle. Colors, spacing and type come from the existing tokens.
3. **Local first, cloud optional.** Every feature works with local parts only (local model, local sandbox,
   our own integrations). Cloud providers are add-ons the person chooses.
4. **The person stays in control.** Anything that acts outside the bot's own space needs an approval card or a
   standing grant. Secrets never reach the model.
5. **One codebase.** Shared contracts, client and interface across platforms; per-platform code only where the
   platform demands it.
6. **Plain, friendly words.** Short labels, no jargon in the interface.

## 3. Users

| User | Needs |
| --- | --- |
| **Individual** (primary) | Bots that do real work on their own machine, private by default, reachable from the phone. |
| **Self-hoster** | Runs the gateway on a home server or VPS so bots work while devices sleep; signs in from every device. |
| **Small team** (later) | Shared bots and group chats on one server, each person with an account. |
| **Builder** | Adds a model, sandbox or integrations provider without touching the rest of the app. |

## 4. Platforms

| Platform | Form | Gateway |
| --- | --- | --- |
| Windows, macOS, Linux | Desktop app (Electron) | Runs one on this computer, or connects to a server |
| Web | Browser app served by the gateway | The gateway that serves it |
| iPhone, iPad, Android | Mobile app (one codebase) | Connects to a gateway: this computer on the same network, or a server |

A phone never runs agents itself; it is a full client of a gateway (P-PLAT-4).

## 5. Requirements

Priority: **M** must (Phase 7 release), **S** should (Phase 7 if time allows), **C** could (later).

### 5.1 Platforms and clients

| ID | Requirement | Pri |
| --- | --- | --- |
| P-PLAT-1 | The same features on desktop, web and mobile, with layouts for phone (<640px), tablet/half-width (640–1099px) and desktop (≥1100px) as in `reference/screens/mobile` and `reference/screens/narrow`. | M |
| P-PLAT-2 | First run asks **where bots run**: *This computer*, *My server*, or *Scan a code* (pair with a gateway another device uses). | M |
| P-PLAT-3 | The desktop app can run the gateway on this computer, keep it running after the window closes (routines keep running), or connect to a server. | M |
| P-PLAT-4 | The mobile app pairs with a gateway by QR code or address, gets push notifications for approvals, finished runs and routine results, and opens the right chat from a notification. | M |
| P-PLAT-5 | The web app is served by the gateway, works in current Chrome, Edge, Firefox and Safari, and installs as a PWA. | M |
| P-PLAT-6 | Phone interactions: drawer for bots, bottom sheets for menus, long press for message actions, full-screen bot panel, Settings and computer. | M |
| P-PLAT-7 | Accounts on a server: sign in, sign out, change password, sessions list. A gateway on this computer needs no account. | M |
| P-PLAT-8 | iPad and Android tablets use the tablet layout with keyboard shortcuts when a keyboard is attached. | S |

### 5.2 Models

| ID | Requirement | Pri |
| --- | --- | --- |
| P-MOD-1 | Any model through one agent runtime (Pi): hosted APIs (Anthropic, OpenAI, Google, xAI, Mistral, Groq, OpenRouter and others) and local servers (Ollama, LM Studio, llama.cpp, vLLM). | M |
| P-MOD-2 | Model roles: a **main** model with ordered **fallbacks**, an **approval** model (checks actions when approvals are automatic), and a **computer-use** model (one that can see the screen, for a main model that can't). | M |
| P-MOD-3 | Per bot and per routine model and thinking level. | M |
| P-MOD-4 | Existing agent CLIs (Claude, Codex, Cursor) stay available as "use your subscription" options. | S |
| P-MOD-5 | A local model is offered first in onboarding when one is detected. | S |
| P-MOD-6 | Usage shows runs, tokens and cost by model, on every platform. | M |

### 5.3 The bot's computer (sandboxes)

| ID | Requirement | Pri |
| --- | --- | --- |
| P-BOX-1 | Each bot gets a computer: terminal, files, a browser and a full desktop. | M |
| P-BOX-2 | Where it runs is a setting: on this computer (Docker or Podman, default), or a cloud sandbox (E2B, Daytona, Boat). | M |
| P-BOX-3 | Watch the bot's screen live; **Take control** to sign in or fix something, then **Hand back**. | M |
| P-BOX-4 | Files survive switching sandbox provider: the gateway keeps the bot's workspace. | M |
| P-BOX-5 | Browser tools that read pages as text (navigate, snapshot, act) so non-vision models can browse. | M |
| P-BOX-6 | Computers sleep when idle and wake on demand (as today). | M |
| P-BOX-7 | "This computer" without a sandbox stays available as the local executor (as today), with approvals. | M |

### 5.4 Connected apps (integrations)

| ID | Requirement | Pri |
| --- | --- | --- |
| P-INT-1 | Our own catalog with OAuth sign-in (as in 0.4.0), custom MCP servers, and **OpenAPI** and **GraphQL** sources. | M |
| P-INT-2 | Optional catalog providers: Composio and Pipedream, each enabled with its own key. The person sees one Connected apps list regardless of source. | M |
| P-INT-3 | Connect from chat: the bot posts a card, the person signs in. | M |
| P-INT-4 | Per-app permissions: which bots, which tools, ask or allow. | M |
| P-INT-5 | Phone integrations on mobile (calendar, reminders, contacts) with the phone's own permission prompts. | C |

### 5.5 Existing features carried forward

Chat, cards, approvals, multiple bots, group chats, routines (schedule, webhook, manual), connected apps, vault,
search, usage, themes and updates all work on every platform (P-CARRY-1, M). Voice chat (#36) follows in
Phase 7 with a local option first (P-VOICE-1, S).

### 5.6 Privacy and independence

| ID | Requirement | Pri |
| --- | --- | --- |
| P-IND-1 | A setup with a local model, local sandbox and our own integrations makes **no** request to any third-party service. | M |
| P-IND-2 | Every cloud dependency (model, sandbox, catalog, update check, web search, push relay) is optional and can be turned off. | M |
| P-IND-3 | No telemetry unless the person turns it on. | M |

### 5.7 Quality and verification

| ID | Requirement | Pri |
| --- | --- | --- |
| P-QA-1 | Each release is checked on every platform with emulators and simulators, screenshots compared with the reference screens, and computer-use checks of the bot's computer. | M |
| P-QA-2 | Third-party services are emulated in tests: with emulate.dev where it covers the service, with our own emulators otherwise. Tests never need paid keys. | M |
| P-QA-3 | A missing key means a live check is **not run**, never passed. | M |

## 6. Non-goals (Phase 7)

- Hosted SaaS operated by us, billing or credits.
- Messaging bridges (WhatsApp, iMessage, SMS, Telegram), meetings, email inboxes, purchases.
- Running agents on the phone itself.
- A redesign of the existing interface.

## 7. Success measures

- Every P-… **M** requirement has passing acceptance checks on Windows, macOS, Linux, web, iOS and Android.
- The offline check (P-IND-1) passes in CI: the full suite and smoke runs with outbound network blocked.
- A new sandbox or integrations provider is added by implementing one interface and passing its contract tests,
  with no change elsewhere.
- Reference-screen comparison shows no unintended visual change to 0.4.0 screens.

## 8. Release plan

Phase 7 ships in steps, each a minor release:

| Step | Content | Release |
| --- | --- | --- |
| 7.1 | Shared packages, server-first gateway, accounts, "choose a server" | 0.5.0 |
| 7.2 | Pi agent runtime, our tools, model roles, model emulator | 0.6.0 |
| 7.3 | Sandbox interface, shared desktop, workspace store, E2B/Daytona/Boat, browser tools | 0.7.0 |
| 7.4 | Integrations interface, Composio/Pipedream, OpenAPI/GraphQL | 0.8.0 |
| 7.5 | Web app | 0.9.0 |
| 7.6 | Mobile apps, push, signing (#119) | 1.0.0 |
| 7.7 | Voice (#36) | 1.1.0 |

Verification work (emulators, offline CI, computer replay) runs alongside every step.

## 9. Open questions

- Push notifications without a third-party relay: self-hosted push (UnifiedPush/ntfy) on Android is possible;
  iOS requires Apple's service. Proposed: APNs/FCM are allowed as the one opt-in exception, off by default.
- Team features (shared bots, roles): planned for Phase 9 (§11).

## 10. Phase 8: memory, library, tasks and teaching

Added 2026-12-02. Same principles as §2: feels like Grok Bot, no visual overhaul, local first.

| ID | Requirement | Pri |
| --- | --- | --- |
| P-MEM-1 | Bots remember facts about the person and their work across chats. Memories are per bot by default and can be shared with every bot. | M |
| P-MEM-2 | The person can see, edit, delete and share memories (Settings › Memory and the bot panel), and turn memory off per bot. | M |
| P-MEM-3 | Memories never hold secrets; anything that looks like a key or password is refused. | M |
| P-LIB-1 | Each bot has a Library: the pages, documents, files and small apps it makes, shown in the bot panel's **Library** tab next to **Activity**, with pins. | M |
| P-LIB-2 | Pages and dashboards open full screen, can be asked about in chat, and can be shared by link (signed-in people on the same gateway; public links off by default). | M |
| P-SKL-1 | Skills: reusable how-tos saved as a `SKILL.md` folder in one library every bot can use, readable and editable by the person. | M |
| P-TSK-1 | Bots keep tasks and to-dos for multi-step work; the person sees progress in the **Activity** tab and can mark items done. | M |
| P-TSK-2 | Bots can hand parts of a job to helper agents (subagents) with a goal and limited tools; their results come back into the chat. | M |
| P-TCH-1 | **Teach a task**: the person records their screen doing a task once; the bot turns it into a skill, which the person reviews before it is saved. | M |
| P-TCH-2 | Recording shows a clear on-screen indicator, can be stopped at any time, and stays on the device unless the person saves the skill. | M |

Out of scope for Phase 8: email inboxes, messaging bridges, templates and sharing, teams.

## 11. Phase 9: email triggers, teams, self-hosting and integrations

Added 2026-12-02. Same principles as §2: feels like Grok Bot, no visual overhaul, local first.

| ID | Requirement | Pri |
| --- | --- | --- |
| P-EML-1 | A routine can start when an email arrives in a mailbox the person connects (IMAP with an app password, Gmail or Outlook), filtered by sender and subject. | M |
| P-EML-2 | The email's sender, subject, body and attachment names reach the run as untrusted input; acting on them follows the bot's normal approvals. Each email starts at most one run. | M |
| P-EML-3 | Mailbox credentials live in the vault or OS keychain and never reach the model, logs or transcript. Only routines that use a mailbox read it. | M |
| P-TEAM-1 | The gateway owner can invite people by link. Each person has their own account and a role: owner, admin or member. One team per gateway. | M |
| P-TEAM-2 | Bots and bot computers are private to their creator or shared with the team; people only see what they own or what is shared with them. | M |
| P-TEAM-3 | Team members can join group chats with shared bots; each message shows who sent it. Approvals go to the person who started the run. | M |
| P-TEAM-4 | Each person's memory, secrets, connected accounts and mailboxes stay theirs, even on shared bots. | M |
| P-HOST-1 | The gateway and web app ship as published Docker images (amd64 and arm64) with a Compose file and a one-line installer that creates random secrets. | M |
| P-HOST-2 | A short guide covers running on a server with HTTPS and connecting the desktop and mobile apps to it. | S |
| P-INT-1 | First-party Google (Gmail, Calendar, Drive) and Microsoft (Outlook, Calendar, OneDrive) connectors, signed in with the person's own OAuth app. | M |
| P-INT-2 | A bigger integration catalog: more hosted MCP servers and the optional Composio and Pipedream catalogs, searchable in one place. | S |

Out of scope for Phase 9: inbound email addresses, several teams per gateway, billing, more sandbox providers,
messaging bridges.

## 12. Phase 10: messaging bridges

Added 2026-12-07. People talk to their bots from Slack, Telegram, Discord and Microsoft Teams. A bridge is one
connection to one of those apps; it carries messages both ways and never changes how a bot behaves.

| ID | Requirement | Pri |
| --- | --- | --- |
| P-MSG-1 | A person can connect a bridge to Slack, Telegram, Discord or Microsoft Teams from Settings and see whether it is connected. | M |
| P-MSG-2 | Slack, Telegram and Discord work without a public URL (Slack Socket Mode, Telegram long polling, the Discord gateway). Teams needs an Azure Bot registration and the gateway's public HTTPS address (`GATEWAY_PUBLIC_URL`, from self-hosting); the app and docs say so plainly. | M |
| P-MSG-3 | Each bridged channel or direct message is linked to one bot, which answers there. @mentioning another bot in that channel brings that bot in, as in group chats. | M |
| P-MSG-4 | Replies stream into one message that is edited in place where the app allows it; files and images go both ways within each app's limits. | M |
| P-MSG-5 | Approval cards show as buttons in the chat where the app supports them, with a text reply (`approve 3` / `deny 3`) everywhere. Only allowed people can answer them. | M |
| P-MSG-6 | Each bridge has an allow list of people, by their ID in that app. Messages from anyone else are ignored without a reply. | M |
| P-MSG-7 | A bridge belongs to a person and is private or shared with the team, like bots. Its tokens are secrets: never in transcripts, logs, errors or model context. | M |
| P-MSG-8 | A bridge reconnects by itself after network loss or restarts, and a short guide covers setting up each app. | S |

Out of scope for Phase 10: WhatsApp, Signal, iMessage, Matrix and other apps; voice and video calls in bridged
apps; a hosted relay for Teams without a public URL; slash-command menus beyond text commands; bridging one
conversation into several apps at once.

## 13. Phase 11: more chat apps

Added 2026-12-10. People also talk to their bots from WhatsApp, Matrix and Signal, on the same bridges as
Phase 10, and Slack and Discord chats show their real names. Each app works differently, and the app and guide
say plainly what that means:

- **WhatsApp** uses Meta's official WhatsApp Cloud API. Meta calls the gateway, so it needs the public HTTPS
  address (`GATEWAY_PUBLIC_URL`). A bot may reply freely only within 24 hours of the person's last message. After
  that, WhatsApp allows only a pre-approved template message (for example "Your bot has an answer, reply to see
  it"), so a long task or a late approval waits until the person writes again.
- **Matrix** connects out to any homeserver; no public address is needed. Only unencrypted rooms are supported.
- **Signal** has no official bot API. It works through the community signal-cli REST API server, run beside the
  gateway, using a phone number linked like a second device. Signal may limit numbers that behave like bots; a
  spare number is recommended.

| ID | Requirement | Pri |
| --- | --- | --- |
| P-MSG2-1 | A person can connect a WhatsApp, Matrix or Signal bridge from Settings, with fields that fit each app, and see whether it is connected. | M |
| P-MSG2-2 | WhatsApp uses the official Cloud API: replies within the 24-hour window, an approved template outside it, approval buttons in the chat, and files both ways. The app explains the window and the public-address need. | M |
| P-MSG2-3 | Matrix works with any homeserver through an access token, with no public address, in unencrypted rooms. | M |
| P-MSG2-4 | Signal works through a signal-cli REST API server the owner runs (a ready compose service is provided) and a linked number, with approvals by text reply. The app says it is not an official bot API. | M |
| P-MSG2-5 | Slack and Discord recent chats and links show the channel or person's name instead of an ID. | S |
| P-MSG2-6 | Everything from Phase 10 holds for the new apps: allow lists, one bot per chat with @mentions, in-chat approvals (buttons where the app has them, `approve N` otherwise), team sharing, tokens as secrets, reconnecting, and a guide for each app. | M |

Out of scope for Phase 11: end-to-end encrypted Matrix rooms; WhatsApp groups, the WhatsApp Business app
(non-API) and unofficial WhatsApp clients; Signal without the REST server, or registering a new Signal number
from the app; iMessage, SMS and other apps; voice and video calls; editing replies in place on WhatsApp and
Signal; marketing or bulk template messages.

## 14. Phase 12: runs that survive a restart

Added 2026-12-12. Restarting the gateway (an update, a crash, a reboot) no longer leaves work half done. Today a
run cut off by a restart is marked as cut off, its waiting approval cards expire, and someone has to press
Resume. From Phase 12 the gateway picks that work up by itself when it starts, and the chat says so.

| ID | Requirement | Pri |
| --- | --- | --- |
| P-RUN-1 | When the gateway starts, each run a restart cut off resumes on its own, once, with a short note in the chat ("Picked up after a restart"). If that attempt fails, the Resume button works as before. | M |
| P-RUN-2 | Approval and choice cards that were waiting when the gateway stopped stay answerable. Answering one resumes the run with that answer. | M |
| P-RUN-3 | A resumed run never repeats a side effect by itself. A tool call that started but didn't finish is shown as "may not have finished", and the bot is told so and decides what to do. | M |
| P-RUN-4 | A routine run cut off by a restart is resumed, not counted as missed or failed, and its history shows it was resumed. | M |
| P-RUN-5 | A run started from a bridge chat (Slack, Telegram, WhatsApp and the others) still delivers its reply and its approval cards to that chat after a restart. | M |
| P-RUN-6 | The owner can turn automatic resuming off in Settings, falling back to today's Resume button. | S |

Out of scope for Phase 12: rooms (group chats) still end as stopped; resuming a run on a different gateway or
machine; replaying tool calls automatically; keeping a provider's live process (Codex, Cursor, a container
session) alive across the restart; runs cut off by the user pressing Stop.

## 15. Phase 13: email addresses for bots

Added 2026-12-12. People email a bot as they would a colleague, and it answers by email. A bot's address is one
the owner already has: a plus alias such as `you+research@gmail.com`, or a mailbox of its own, connected through
the Gmail, Outlook or IMAP mailboxes of #280. No inbound mail service, domain or public address is needed.

| ID | Requirement | Pri |
| --- | --- | --- |
| P-MAIL-1 | The owner gives a bot an email address in Settings › Bridges: pick a connected mailbox and, optionally, a plus alias. Mail to that address reaches the bot; other mail in the mailbox is left alone. | M |
| P-MAIL-2 | Only senders on the bot's allow list (addresses or whole domains) reach it. Other mail is ignored, left unread, and listed in the bridge's log. Mail that fails the provider's SPF/DKIM/DMARC check is ignored even from an allowed address. | M |
| P-MAIL-3 | Each email thread is a thread in the bot's chat. Replies in the same email thread continue it. Attachments arrive as files in the bot's inbox. | M |
| P-MAIL-4 | The bot replies by email in the same thread, from the bot's address, with its files attached. Long work sends one reply when done, not a stream. | M |
| P-MAIL-5 | Approval cards reach the sender by email as a numbered list; replying `approve 1` or `deny 1` answers them, as on other bridges. They can also be answered in the app. | M |
| P-MAIL-6 | Everything from Phases 10 to 12 holds: one bot per address, team sharing, secrets kept out of the transcript, reconnecting, runs that survive a restart, and a guide. | M |

Out of scope for Phase 13: receiving through a mail service webhook (Mailgun, Postmark, Cloudflare) or a domain
of our own; sending mail from bots other than as replies; HTML email composition beyond simple formatting;
mailing lists and CC'd groups as allowed senders; read receipts.

## 16. Phase 14: team polish

Added 2026-12-16. Teams (Phase 9) work, but they feel bare: invites are a raw link, shared bots can be changed by
anyone they're shared with, and nobody can see who uses what. Phase 14 follows the reference app's team model:
a named team, invites by email or link with a role and an expiry, team bots that the team proposes changes to
and the owner or an admin approves, team memories and routines, and usage per person. It also makes updates
less confusing: the first launch after an update was silent for 30 to 60 seconds while the installer ran.

| ID | Requirement | Pri |
| --- | --- | --- |
| P-TEAM2-1 | Settings › Team shows the team's name (editable by owner and admins), everyone with their role and when they were last active, and pending invites. Owners and admins can change roles, remove people and transfer ownership. | M |
| P-TEAM2-2 | Invites go by email address (one or several) or by link, each with a role and an expiry (1 day to 30 days, default 7). Pending invites can be copied again or revoked. A team setting limits inviting to owner and admins. | M |
| P-TEAM2-3 | A person adds one of their bots to the team ("Add to team"). They choose which of their secrets the team bot may keep; the rest are left behind. Team bots are listed with their owner, last activity and routines. | M |
| P-TEAM2-4 | On a team bot, members chat and use it. Changes to its instructions, skills, memory, routines or computer by a member become proposals; the bot's owner or an admin approves or rejects each one, and the member sees the outcome. The owner and admins change it directly. A team setting can let members change team bots directly. | M |
| P-TEAM2-5 | A person can promote facts the bot learned with them to the team bot's shared memory (owner and admins directly, members as a proposal). A routine on a team bot can run for the team. | S |
| P-TEAM2-6 | Settings › Usage shows usage by bot or by person, with "You" highlighted; owners and admins see everyone, members see themselves. | M |
| P-TEAM2-7 | After an update is chosen, a small window says "Updating SmartyPrompts…" until the new version opens, and each startup step's time is logged so a slow launch can be diagnosed. | M |

Out of scope for Phase 14: several teams per gateway, billing and seats, SSO/SCIM, live presence, per-person
spending limits, an organization admin above teams.
