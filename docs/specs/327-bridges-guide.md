# #327 Bridges setup guide

Issue: #327 · Milestone: Phase 10 · Messaging bridges · Requirements: FR-MSG-10 · Design: [TRD §9](../TRD.md) (10-10)

## Goal

One guide, `docs/bridges.md`, that takes a person from nothing to a working bridge in each app.

## Scope

- In: `docs/bridges.md` (how a bridge behaves: allow lists, links, approvals, tokens, reconnect; then Slack,
  Telegram, Discord and Teams: creating the app or bot, scopes and intents, the tokens Settings asks for, finding
  user IDs and chat IDs; linking chats; troubleshooting); a section in `docs/self-host.md` linking to it.
- Out: screenshots of the apps' own consoles (they change often). Settings › Bridges (#326) names the guide in its
  intro and add dialog.

## Design

Field names match the add dialog (#326): Slack bot token and app-level token; Telegram and Discord bot token; Teams
App ID, client secret and Tenant ID. Teams allow-list IDs are Entra object IDs (`aadObjectId`). The Teams section
says plainly that it needs an Azure Bot registration and `GATEWAY_PUBLIC_URL` over HTTPS, and gives the messaging
endpoint.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Creating the app or bot in Slack, Telegram, Discord and Teams, with scopes and intents | `docs/bridges.md`, a section per app (manual read) |
| Finding user IDs for the allow list | "User IDs" in each app's section |
| Teams states the Azure Bot registration and GATEWAY_PUBLIC_URL over HTTPS | `docs/bridges.md` › Microsoft Teams |
| Linked from the self-hosting guide and Settings › Bridges | `docs/self-host.md` › Messaging bridges; #326's intro and add dialog name `docs/bridges.md` |

## Risks and open questions

- The Slack scopes and Teams details follow #322 and #325; if those adapters change what they need, this guide
  changes with them.
