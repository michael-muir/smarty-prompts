# SmartyPrompts: System Requirements (SRD)

Status: draft for Phase 7 · Last updated: 2026-12-01

Derived from the [PRD](PRD.md); the design that meets these is in the [TRD](TRD.md). Each requirement is
testable and names how it is verified: **T** automated test, **E** emulator/simulator run, **C** computer-use
or screenshot check, **M** written manual check.

## 1. System context

```
 Desktop app ─┐
 Web app ─────┼── HTTPS + SSE ──► Gateway ──► Agent runtime (Pi) ──► Model providers (local or hosted)
 Mobile app ──┘     (auth)          │                │
                                    │                ├──► Tool layer ──► Sandbox providers (Docker/Podman, E2B, Daytona, Boat)
                                    │                └──► Integrations (own MCP/OAuth, Composio, Pipedream, OpenAPI, GraphQL)
                                    ├── Stores: transcripts, bots, routines, vault, accounts, workspaces
                                    └── Push relay (optional)
```

External systems are all optional except the person's own devices.

## 2. Functional requirements

### 2.1 Gateway and clients

| ID | Requirement | From | Verify |
| --- | --- | --- | --- |
| FR-GW-1 | The gateway runs standalone (`node`, container image, or launched by the desktop app) and serves the API and the web app on one port. | P-PLAT-3, P-PLAT-5 | T, E |
| FR-GW-2 | The gateway listens on 127.0.0.1 unless accounts or a token are configured; remote access requires HTTPS (directly or behind a reverse proxy). | P-PLAT-7 | T |
| FR-GW-3 | Clients use one versioned API (`/api/v1`) over HTTPS with SSE for live events; desktop IPC calls map one to one onto it. | P-PLAT-1 | T |
| FR-GW-4 | Sessions: account sign-in returns a session cookie (web) or a device token (desktop, mobile); tokens are revocable from Settings › Account. | P-PLAT-7 | T |
| FR-GW-5 | Pairing: an authenticated client shows a QR code holding the gateway address and a one-time pairing code valid 10 minutes; redeeming it issues a device token. | P-PLAT-2, P-PLAT-4 | T, E |
| FR-GW-6 | A gateway on this computer with no accounts accepts only the local desktop app and paired devices. | P-PLAT-3 | T |
| FR-GW-7 | The desktop app keeps a local gateway running after the window closes when the person chooses; "Quit and stop bots" stops it. | P-PLAT-3 | T, M |
| FR-GW-8 | Every list and event the desktop shows today is available to every client (bots, transcript, rooms, routines, connectors, vault metadata, usage, computer status). | P-CARRY-1 | T |

### 2.2 Agent runtime and models

| ID | Requirement | From | Verify |
| --- | --- | --- | --- |
| FR-AG-1 | One agent loop (Pi) runs every turn for API-backed models; it emits only `ProviderEvent`s, and only the gateway writes transcript entries. | P-MOD-1 | T |
| FR-AG-2 | Providers are configured per connection: API key or base URL, models discovered where the provider lists them, capabilities (images, thinking, context limit) recorded per model. | P-MOD-1 | T |
| FR-AG-3 | Fallbacks: when the main model fails with a retryable error or limit, the turn continues on the next fallback; the transcript notes the switch. | P-MOD-2 | T |
| FR-AG-4 | Approval model: when a bot's approvals are "automatic", the approval model decides allow/ask; it never sees secret values. | P-MOD-2 | T |
| FR-AG-5 | Computer-use model: if the main model can't read images, screen tools are delegated to the computer-use model for a stated goal and its summary returns to the main model. | P-MOD-2 | T, C |
| FR-AG-6 | A paused turn (approval, question card, takeover, secret request) stores a checkpoint; resuming uses the same models and continues without repeating completed tool calls. | P-CARRY-1 | T |
| FR-AG-7 | Agent-CLI providers (Claude, Codex, Cursor) remain selectable and keep passing the provider contract tests. | P-MOD-4 | T |
| FR-AG-8 | Every model call and tool call takes an `AbortSignal`; Stop ends the turn within 2 seconds. | NFR-REL | T |

### 2.3 Tools and sandboxes

| ID | Requirement | From | Verify |
| --- | --- | --- | --- |
| FR-SB-1 | Built-in tools (shell, files, browser, screen, vault use, connectors, routines, hand-off) are gateway tools available to every model. | P-BOX-1 | T |
| FR-SB-2 | A `SandboxProvider` supplies: lifecycle (create/reconnect, stop, destroy), commands with streamed output, files (list/read/write, workspace import/export), desktop (observe, actions, live view session). | P-BOX-2 | T |
| FR-SB-3 | Providers: Docker/Podman (default), E2B, Daytona, Boat. Each passes the sandbox contract tests against its emulator. | P-BOX-2 | T |
| FR-SB-4 | The gateway owns each bot's workspace; switching provider exports from the old sandbox and imports into the new one. | P-BOX-4 | T |
| FR-SB-5 | Live view uses one token-protected screen gateway; view and control are separate capabilities; Take control pauses the bot's screen tools until Hand back. | P-BOX-3 | T, C |
| FR-SB-6 | Browser tools `browser_navigate`, `browser_snapshot`, `browser_act` drive the sandbox's Chromium over DevTools bound to the sandbox's loopback. | P-BOX-5 | T, C |
| FR-SB-7 | Idle computers sleep after the configured time and wake on the next tool call (as #29). | P-BOX-6 | T |
| FR-SB-8 | The local executor (#30) remains a sandbox option, "This computer", with approvals and grants (#31). | P-BOX-7 | T |

### 2.4 Integrations

| ID | Requirement | From | Verify |
| --- | --- | --- | --- |
| FR-IN-1 | An `IntegrationProvider` lists apps, starts sign-in, lists tools for a connected account and calls a tool. | P-INT-1, P-INT-2 | T |
| FR-IN-2 | Built-in sources: our catalog with OAuth (DCR where supported), custom MCP (HTTP and stdio), OpenAPI 3 documents, GraphQL endpoints. | P-INT-1 | T |
| FR-IN-3 | Optional sources: Composio and Pipedream, each enabled with its own key; their apps appear in the same catalog, marked by source. | P-INT-2 | T |
| FR-IN-4 | Credentials are stored encrypted in the vault store, never in transcripts, logs or model context. | NFR-SEC | T |
| FR-IN-5 | Per-app permissions: allowed bots, enabled tools, ask/allow per tool. | P-INT-4 | T |
| FR-IN-6 | A bot can post a connect card; finishing sign-in on any device completes it. | P-INT-3 | T, E |

### 2.5 Mobile and web specifics

| ID | Requirement | From | Verify |
| --- | --- | --- | --- |
| FR-MO-1 | Layout breakpoints: phone <640px, tablet 640–1099px, desktop ≥1100px, matching `reference/screens/mobile` and `narrow`. | P-PLAT-1 | C |
| FR-MO-2 | Push: approvals, questions, finished runs and routine results notify paired devices; tapping opens the chat at the entry. | P-PLAT-4 | E |
| FR-MO-3 | Mobile keeps working on a flaky network: SSE resumes from the last event (as #6), sends are queued and retried once online. | P-PLAT-4 | T, E |
| FR-MO-4 | The web app is a PWA with offline shell and update prompt. | P-PLAT-5 | E |
| FR-MO-5 | Touch targets at least 44×44 pt; long press equals right-click; swipe back closes full-screen views. | P-PLAT-6 | C, M |

### 2.6 Independence

| ID | Requirement | From | Verify |
| --- | --- | --- | --- |
| FR-IND-1 | With a local model, local sandbox and own integrations, a full session (chat, tool, approval, routine, computer) makes no outbound connection beyond loopback and the LAN. | P-IND-1 | T (offline CI) |
| FR-IND-2 | Update checks, web search, push relay and cloud catalogs each have an off switch and are off when unconfigured. | P-IND-2 | T |
| FR-IND-3 | No analytics or crash reporting is sent unless enabled in Settings. | P-IND-3 | T |

## 3. Non-functional requirements

| ID | Area | Requirement | Verify |
| --- | --- | --- | --- |
| NFR-SEC-1 | Security | Secrets (keys, vault values, tokens) never appear in transcripts, logs, errors or model context. | T |
| NFR-SEC-2 | Security | Anything acting outside the bot's sandbox needs an approval card or a standing grant. | T |
| NFR-SEC-3 | Security | Passwords hashed with a memory-hard KDF; session and device tokens are random 256-bit, stored hashed. | T |
| NFR-SEC-4 | Security | Remote access only over HTTPS; CORS limited to the gateway's own origin and app origins. | T |
| NFR-SEC-5 | Security | DevTools/VNC ports of sandboxes are never published beyond the screen gateway. Exception (owner, 2026-12-01), for cloud desktops only: an E2B desktop's VNC WebSocket is reached through E2B's token-protected per-port host, and only the screen gateway holds that token (never the model, transcript or logs). See `docs/specs/170-e2b-desktop.md`. | T |
| NFR-REL-1 | Reliability | A gateway restart resumes interrupted runs as "cut off" (as #22); no entry is lost. | T |
| NFR-REL-2 | Reliability | Every long operation stops promptly on abort. | T |
| NFR-PERF-1 | Performance | First event of a turn reaches the client within 300 ms of the model's first token on LAN. | T |
| NFR-PERF-2 | Performance | Transcript of 10,000 entries scrolls at 60 fps on a mid-range phone. | E |
| NFR-PERF-3 | Performance | Mobile cold start to last chat under 2 s on a mid-range phone. | E |
| NFR-A11Y-1 | Accessibility | Keyboard use and visible focus everywhere; screen-reader labels; respects reduced motion and text size. | C, M |
| NFR-UX-1 | Look | Colors, spacing and type from tokens only; 0.4.0 screens unchanged unless a spec says so. | C |
| NFR-XP-1 | Cross-platform | Paths through `node:path`; shortcuts `CmdOrCtrl`; one shell interface per OS. | T |
| NFR-OPS-1 | Operations | Gateway runs on 2 vCPU / 4 GB; each awake computer up to 2 GB. | M |
| NFR-OPS-2 | Operations | Backup and restore of the data directory is one command. | T |
| NFR-DEP-1 | Dependencies | Exact versions pinned; each new dependency justified in its spec. | M |

## 4. Verification requirements

| ID | Requirement |
| --- | --- |
| VR-1 | Layers: unit and contract tests (every PR); agent-loop tests against the model emulator (every PR); computer replay in a real sandbox image against a local fixture site (nightly); platform runs on emulators and simulators (nightly, and on PRs touching a platform); real-model and cloud-sandbox checks (explicit command only). |
| VR-2 | Third-party emulation: use **emulate.dev** emulators where they cover a service (OAuth providers and SaaS APIs behind integrations). For anything not covered, build our own under `test/emulators/`: model emulator (OpenAI-, Anthropic- and Gemini-compatible), sandbox emulators (E2B, Daytona, Boat API shapes), catalog emulators (Composio, Pipedream), push emulator (APNs/FCM). |
| VR-3 | Each emulator is deterministic, offline, replays recorded fixtures, and is itself tested against a recorded real exchange so drift is noticed when fixtures are refreshed. |
| VR-4 | Platform runs: Android emulator and iOS simulator drive the mobile app; Playwright drives the web app in Chromium, Firefox and WebKit; the desktop smoke run stays. |
| VR-5 | Screenshot checks compare each core screen at each breakpoint with `reference/screens` and the last approved capture; differences need approval in the PR. |
| VR-6 | Computer-use checks: a scripted agent (model emulator) and a vision-model run (explicit) operate the bot's computer through the screen tools and the result is checked by screenshot and file state. |
| VR-7 | Offline CI: the suite and smoke runs with outbound network blocked except loopback (FR-IND-1). |
| VR-8 | A live check without its key reports **not run**. |

## 5. Constraints

- Node 23.6+ with erasable TypeScript only; Biome; `node:test`; strict types (see `CLAUDE.md`).
- Grok Bot's name, mascot, art and copy are references only and are replaced before release.
- No calls to private endpoints of Cursor or xAI; no messages to the real Grok Bot app.
- The reference project used for mobile behavior is not named in code, docs or specs.

## 6. Traceability

| PRD | SRD |
| --- | --- |
| P-PLAT-1…8 | FR-GW-1…8, FR-MO-1…5 |
| P-MOD-1…6 | FR-AG-1…8 |
| P-BOX-1…7 | FR-SB-1…8 |
| P-INT-1…5 | FR-IN-1…6 |
| P-IND-1…3 | FR-IND-1…3 |
| P-QA-1…3 | VR-1…8 |
| P-CARRY-1 | FR-GW-8, FR-AG-6 |

## 7. Phase 8 requirements

| ID | Requirement | From | Verify |
| --- | --- | --- | --- |
| FR-MEM-1 | A memory store keeps `{id, botId \| "shared", text, source entry, createdAt, updatedAt}`; tools `remember`, `recall` (search), `forget`; relevant memories are added to a run's context within a size budget. | P-MEM-1 | T |
| FR-MEM-2 | Routes to list, edit, delete, share and turn memory off per bot; every change is visible in Settings › Memory. | P-MEM-2 | T, C |
| FR-MEM-3 | `remember` refuses text that matches the secret patterns used for redaction; memories never enter logs. | P-MEM-3, NFR-SEC-1 | T |
| FR-LIB-1 | A library store per bot holds items `{id, kind: page\|doc\|file\|app, title, path, pinned, updatedAt}` backed by files in the bot's workspace; tools to create, update and list items. | P-LIB-1 | T |
| FR-LIB-2 | Pages render in a sandboxed frame (opaque origin, no access to the app, strict CSP). No network unless the person turns on "Allow this app to use the internet" for that item, which allows HTTPS fetches, images and media only (#274). Share links need a signed-in session on the same gateway. A public link is off until the person turns it on for one item: a 256-bit token stored hashed, read-only, rate-limited, revoked at once when turned off, and reachable only when the gateway is (#274). Bots can't turn either on. | P-LIB-2, NFR-SEC-4 | T, C |
| FR-SKL-1 | Skills live in `DATA_DIR/skills/<slug>/SKILL.md` (plus optional files); tools `list_skills`, `read_skill`, `save_skill`; skill names and summaries are offered to every run; the person can edit and delete them. | P-SKL-1 | T |
| FR-TSK-1 | Tasks and to-dos are entries with state (open, done, cancelled) per bot; tools to add, update and finish them; `task-changed` events reach every client. | P-TSK-1 | T |
| FR-TSK-2 | A subagent is a child run with its own goal, a subset of the parent's tools and the same approval policy; it reports a summary back as a transcript entry; Stop on the parent stops its children. | P-TSK-2, FR-AG-8 | T |
| FR-TCH-1 | Desktop recording captures the screen (and optionally the person's narration) with a visible indicator; frames are sampled and described by the computer-use (vision) model into steps; the draft skill is shown for review before `save_skill`. | P-TCH-1 | T, C |
| FR-TCH-2 | Recordings are stored only in a temp folder and deleted after save or cancel; nothing is uploaded except frames sent to the chosen model, which the person is told about before recording. | P-TCH-2, P-IND-1 | T |

## 8. Phase 9 requirements

| ID | Requirement | From | Verify |
| --- | --- | --- | --- |
| FR-EML-1 | A mailbox store keeps `{id, ownerId, kind: imap\|gmail\|outlook, address, secretRef}`; IMAP uses TLS only; Gmail and Outlook use the connector OAuth tokens. Adding a mailbox checks the sign-in. | P-EML-1, P-EML-3 | T |
| FR-EML-2 | `RoutineTrigger` gains `"email"`. A routine's email trigger holds `{mailboxId, from[], subjectContains?}`; `from` is required (no trigger fires for any sender). The watcher uses IMAP IDLE where offered, else polls every 2 minutes, and takes an `AbortSignal`. | P-EML-1 | T |
| FR-EML-3 | Each email fires once: dedupe by `Message-ID` per routine, kept 30 days. A mailbox fires at most 20 runs an hour; the rest are skipped and shown in the routine's history. Mail missed while the app was closed fires once on open, as with schedules. | P-EML-2 | T |
| FR-EML-4 | The run gets the email as a fenced, labelled untrusted block (sender, subject, date, text body cut to 20 kB, attachment names and sizes). Attachments are saved to the workspace only when the trigger says so. | P-EML-2, NFR-SEC-2 | T |
| FR-EML-5 | Mailbox passwords and tokens are stored in the vault/keychain, redacted from logs and errors, and never passed to the model. | P-EML-3, NFR-SEC-1 | T |
| FR-TEAM-1 | Accounts gain `role: owner\|admin\|member`. Invites are single-use links (256-bit token stored hashed, 7-day expiry, revocable) that create an account. Owners and admins invite and remove people; only the owner changes roles. | P-TEAM-1 | T |
| FR-TEAM-2 | Bots, bot computers, routines and library items have `ownerId` and `visibility: private\|team`. Every route and event stream checks access in one place (`server/src/auth/access.ts`); a person never receives entries of a bot they can't see. Existing data migrates to the first owner. | P-TEAM-2 | T |
| FR-TEAM-3 | Transcript user entries carry `authorId`; approval cards go to the person who started the run (admins can answer for shared bots). Group chats list members and show names. | P-TEAM-3 | T, C |
| FR-TEAM-4 | Memory, vault entries, connector accounts and mailboxes are keyed by person. A run uses the memory and secrets of the person who started it; a routine uses its owner's. | P-TEAM-4, NFR-SEC-1 | T |
| FR-HOST-1 | Release builds push `ghcr.io/michael-muir/smarty-prompts` for `linux/amd64` and `linux/arm64`, tagged with the version and `latest`; `infra/compose/compose.yaml` and `install.sh` create `.env` with random secrets, keep an existing one, and start the gateway with web clients. | P-HOST-1 | T, C |
| FR-HOST-2 | `docs/self-host.md`: requirements, install, update, HTTPS with Caddy, backups of `DATA_DIR`, connecting apps. | P-HOST-2 | C |
| FR-INT-1 | Google and Microsoft connectors use OAuth 2.0 with PKCE and the person's own client ID; tokens in the vault; tools for mail (search, read, draft, send with approval), calendar (list, create with approval) and files (search, read). Tests use emulators. | P-INT-1 | T |
| FR-INT-2 | The catalog merges hosted MCP, Composio and Pipedream entries into one searchable list with filters and dedupes by app. | P-INT-2 | T, C |

## 9. Phase 10 requirements

| ID | Requirement | From | Verify |
| --- | --- | --- | --- |
| FR-MSG-1 | A bridge store keeps `{id, ownerId, visibility: private\|team, kind: slack\|telegram\|discord\|teams, name, secretRefs, allow[], links[]}`. Adding a bridge checks the credentials with the app before saving. | P-MSG-1, P-MSG-7 | T |
| FR-MSG-2 | Slack uses Socket Mode (app-level token), Telegram uses `getUpdates` long polling, Discord uses the gateway websocket; none opens a listening port. Teams receives Bot Framework activities at `POST /bridges/:id/teams/messages` on `GATEWAY_PUBLIC_URL`, validates the Bot Framework JWT (issuer, audience = app ID, signing keys from the published OpenID metadata), and refuses to start without an HTTPS public URL. | P-MSG-2 | T |
| FR-MSG-3 | A link maps `{bridgeId, chatId}` (channel, group or DM) to one bot and one conversation. Messages in an unlinked chat get one short "not linked" reply to allowed people only. @mentions of other visible bots in a linked chat route as in group chats (#37). | P-MSG-3 | T |
| FR-MSG-4 | Inbound text, mentions, files and images map to transcript user entries with `authorId` set to the linked person and the platform user ID kept as metadata; files over 20 MB or the app's own limit are refused with a reply. Outbound text is converted to each app's markup; long replies are split at the app's limit. | P-MSG-4 | T |
| FR-MSG-5 | Streaming replies post one message and edit it at most once per second (Telegram and Discord: once per 1.5 s), with a final edit when the turn ends. Apps or chats that refuse edits get the final reply only. | P-MSG-4 | T |
| FR-MSG-6 | Approval cards render as buttons (Slack Block Kit, Telegram inline keyboard, Discord components, Teams Adaptive Card) plus a text line `approve N` / `deny N`. A press or reply counts only from an allowed person who may answer that run (FR-TEAM-3); others get an ephemeral or silent refusal. A card answered elsewhere is updated to show the result. | P-MSG-5 | T |
| FR-MSG-7 | Each bridge's `allow` list holds platform user IDs and is required (an empty list ignores everyone). Messages, button presses and edits from people not on it are dropped before any bot or model sees them, and counted in the bridge's status. | P-MSG-6, NFR-SEC-2 | T |
| FR-MSG-8 | Bridges follow the team access check (`access.ts`): only the owner edits a bridge; a team bridge can link only bots the owner can see and team members can be on its allow list. Bridge tokens live in the vault/keychain, are redacted from logs and errors, and never reach the model or transcript. | P-MSG-7, NFR-SEC-1 | T |
| FR-MSG-9 | Each connection takes an `AbortSignal`, reconnects with exponential backoff (1 s doubling to 60 s, with jitter), honours the app's retry-after and rate-limit replies, and resumes without duplicating messages (dedupe by platform message ID, kept 24 h). | P-MSG-8 | T |
| FR-MSG-10 | `docs/bridges.md` covers creating the app or bot in each platform, the scopes or intents to grant, finding user IDs for the allow list, and the Teams public URL requirement. | P-MSG-8 | C |

## 10. Phase 11 requirements

| ID | Requirement | From | Verify |
| --- | --- | --- | --- |
| FR-MSG2-1 | `BridgeKind` adds `whatsapp`, `matrix`, `signal`. `BridgeLimits` adds `buttons` (most per message, 0 = none) and `buttonTitle` (most characters); when buttons are absent or don't fit, approvals use the `approve N` / `deny N` text line alone. Existing stores load unchanged. | P-MSG2-1, P-MSG2-6 | T |
| FR-MSG2-2 | WhatsApp receives at `POST /bridges/:id/whatsapp/webhook` on an HTTPS `GATEWAY_PUBLIC_URL` and refuses to start without one. It answers Meta's GET verification with the bridge's verify token and drops any POST whose `X-Hub-Signature-256` is not the HMAC-SHA256 of the raw body under the app secret (constant-time compare). It sends through the Graph API with the access token: text (4,096 limit), interactive reply buttons (at most 3, titles at most 20 characters), media upload and download. It does not edit messages (`canEdit: false`). | P-MSG2-2 | T |
| FR-MSG2-3 | WhatsApp tracks each chat's last inbound message time. Within 24 h, replies and cards are sent normally. After 24 h, the adapter throws `WindowClosedError`; the core sends the bridge's approved template (name + language, one text parameter) once per closed window and keeps the reply in the bot's chat; the next inbound message reopens the window and delivers the waiting reply. Without a template, nothing is sent and the bridge status says why. | P-MSG2-2 | T |
| FR-MSG2-4 | Matrix uses the client-server API: `/account/whoami` to check, `/sync` long polling (30 s) with a filter and a persisted `next_batch`, `PUT …/send/…/{txnId}` with idempotent transaction IDs, edits as `m.replace` relations, authenticated media download with v3 fallback, upload through `/_matrix/media/v3/upload`. It joins only on invites from allowed people. Rooms with `m.room.encryption` are not linked and are marked unsupported. Approvals: text, plus ✅ / ❌ reactions on the card from allowed people. | P-MSG2-3 | T |
| FR-MSG2-5 | Signal talks to a signal-cli REST API server in `json-rpc` mode: `/v1/about` to check, the `/v1/receive/{number}` websocket to receive, `/v2/send` to send (text, base64 attachments), typing indicators, `/v1/qrcodelink` to link a number. Sync messages from the linked number are ignored; no edits, no buttons. Because the server has no auth, a URL that isn't loopback or a compose service name needs an explicit owner override. `infra/compose/compose.yaml` has a `signal` profile with the server pinned to an exact image tag and no published port. | P-MSG2-4 | T |
| FR-MSG2-6 | Allow lists, links, @mentions, dedupe, backoff, rate limits, abort and access rules from FR-MSG-3 to FR-MSG-9 apply unchanged. Allow-list IDs are E.164 phone numbers (WhatsApp, Signal) or `@user:server` (Matrix). App secrets, access tokens and verify tokens are bridge secrets. | P-MSG2-6, NFR-SEC-1 | T |
| FR-MSG2-7 | Adapters may implement `chatInfo(chatId)`. Slack uses `conversations.info` and `users.info`; Discord uses `GET /channels/{id}`. The core caches names for 24 h per bridge, retries failures at most hourly, falls back to the ID, and fills `chatName` on recent chats and links. A missing scope never stops a bridge. | P-MSG2-5 | T |
| FR-MSG2-8 | Settings › Bridges shows per-app fields (WhatsApp: phone number ID, access token, app secret, template and language, plus the webhook URL and verify token to copy; Matrix: homeserver, access token; Signal: server URL, number, link by QR code) and each app's limits in plain words. | P-MSG2-1 | T |
| FR-MSG2-9 | `docs/bridges.md` covers WhatsApp (Meta app, tokens, webhook, template, the 24-hour window), Matrix (bot account, token, no encrypted rooms), Signal (compose service, linking, no official bot API) and the new Slack scopes. | P-MSG2-6 | C |

## 11. Phase 12 requirements

| ID | Requirement | From | Verify |
| --- | --- | --- | --- |
| FR-RUN-1 | On start, after the leftovers are closed, the gateway resumes every run entry that is `cutOff`, the latest of its conversation (`isLatestCutOff`), not in a room, not already resumed and not cut off by Stop. Each is tried once (the run body records `autoResume: "tried"` before launch, so a crash during resume doesn't loop). Resumes run one bot at a time per bot and at most 3 at once, after the providers are ready. A failed attempt leaves the manual Resume in place. | P-RUN-1 | T |
| FR-RUN-2 | A resumed run's first entry is a `notice` "Picked up after a restart"; the app shows it like other notices. | P-RUN-1 | T |
| FR-RUN-3 | Pending `approval` and `choice` entries of a cut-off run are not expired on start. They stay `pending` and are marked `orphaned: true`. Answering one through any route (app, bridge, push) records the decision and resumes the run with the answer in the resume prompt; the auto-resume of FR-RUN-1 is skipped for a run that is waiting on such a card. Other card kinds still expire. An orphaned card not answered in 7 days expires. | P-RUN-2 | T |
| FR-RUN-4 | Tool steps (`status` entries) still `running` at start become `state: "unknown"` ("may not have finished"), not `failed`. The resume prompt lists them by tool name and arguments summary, says they may or may not have taken effect, and tells the bot to check before repeating anything with side effects. Nothing is re-executed by the gateway. | P-RUN-3 | T |
| FR-RUN-5 | A routine run (`routineId` on the run) cut off by a restart is resumed by FR-RUN-1 and not re-queued as missed. The routine's history event becomes `resumed`, then the resumed run's outcome. | P-RUN-4 | T |
| FR-RUN-6 | A bridge run is resumed with its `via` sender kept. The bridge sink attaches to resumed runs whose original message came through it (matching bridge id and chat) and streams the reply and cards to that chat, using the persisted card links of #345. | P-RUN-5 | T |
| FR-RUN-7 | Settings › General has "Resume work after a restart" (on by default), stored in the gateway settings; off restores the pre-Phase-12 behaviour. | P-RUN-6 | T |
| FR-RUN-8 | Tests restart a real gateway (same data dir) mid-run with the `fake` provider: mid-text, mid-tool, waiting on a card, a routine run and a bridge run. | P-RUN-1..5 | T |

## 12. Phase 13 requirements

| ID | Requirement | From | Verify |
| --- | --- | --- | --- |
| FR-MAIL-1 | `BridgeKind` adds `email`. Config: `mailboxId` (an existing #280 mailbox the owner can use) and optional `alias` (the `+tag`). The adapter watches the mailbox through the existing `MailSource` loop and takes only messages whose To/Cc/Delivered-To matches the address (with the alias when set). | P-MAIL-1 | T |
| FR-MAIL-2 | Allow list entries are full addresses or `@domain`. Mail from others is not marked read and is logged in the bridge's status (sender, subject, time; at most 50). The adapter reads `Authentication-Results` (IMAP) or the provider's equivalent and drops mail with an explicit SPF, DKIM or DMARC `fail`. Its own replies and auto-replies (`Auto-Submitted`, `Precedence: bulk`) are ignored. | P-MAIL-2, NFR-SEC-1 | T |
| FR-MAIL-3 | The chat ID is the root `Message-ID` of the email thread (found through `References` / `In-Reply-To`, or the provider's thread ID); each maps to a thread in the bot's chat. The text is the new part of the message (quoted history and signatures stripped, plain text preferred, HTML converted). Attachments up to the bridge file limit become run files. | P-MAIL-3 | T |
| FR-MAIL-4 | Replies go out with `In-Reply-To` and `References` set, subject `Re: …`, from the bot's address: SMTP for IMAP mailboxes (host, port, TLS required, same app password), Gmail `users.messages.send` (scope `gmail.send`) and Graph `sendMail`/`reply` (scope `Mail.Send`). `canEdit: false`; the core sends the final reply once. Markdown is sent as plain text with a simple HTML part. | P-MAIL-4 | T |
| FR-MAIL-5 | Approvals are a numbered list in the reply with `approve N` / `deny N` instructions; `limits.buttons` is 0. The existing parser answers them from a reply's first lines. | P-MAIL-5 | T |
| FR-MAIL-6 | Connectors that lack the send scope show "Reconnect to allow sending" in Settings, and the email bridge won't start until they have it. | P-MAIL-4 | T |
| FR-MAIL-7 | Bridge rules FR-MSG-3 to FR-MSG-9, FR-RUN-6 and the bridge guide apply. Secrets stay in the mailbox's secret store. | P-MAIL-6 | T |

## 13. Phase 14 requirements

| ID | Requirement | From | Verify |
| --- | --- | --- | --- |
| FR-TEAM2-1 | `GET /team` adds `name`, each person's `lastActiveAt` (updated at most once a minute from authenticated requests) and pending invites with role, expiry and how they were sent. `PUT /team {name}` and `POST /team/owner {userId}` (owner only; the old owner becomes admin) are added. | P-TEAM2-1 | T |
| FR-TEAM2-2 | `POST /team/invites {emails?, role, expiresInDays}` creates one invite per address (sent by the gateway's mail if a mailbox is set up for it, else shown as links to send yourself) or one link; expiry 1 to 30 days. Expired invites are refused and listed as expired. Team setting `invitesByAdminsOnly` (default true). | P-TEAM2-2 | T |
| FR-TEAM2-3 | `POST /bots/:id/team {keepSecrets}` turns a personal bot into a team bot (`team: true`), listed under Team bots for everyone. Secrets not kept are removed from the bot's scope. A team bot shows `ownerId`, `lastActiveAt` and its routines. | P-TEAM2-3 | T |
| FR-TEAM2-4 | A member's change to a team bot (instructions, name/face, skills, memory, routines, computer settings) is stored as a proposal `{id, botId, by, change, createdAt, status}` and not applied. `GET /bots/:id/proposals`, `POST /bots/:id/proposals/:pid {decision}` (bot owner or admin) apply or drop it and notify the proposer. Team setting `membersEditTeamBots` (default false) skips proposals. | P-TEAM2-4 | T |
| FR-TEAM2-5 | Memory facts carry `scope: "person" | "team"`; `POST /bots/:id/memory/promote {factIds}` moves them to team scope (or proposes it). A routine on a team bot has `forTeam`; its runs belong to the routine's owner for approvals. | P-TEAM2-5 | T |
| FR-TEAM2-6 | `GET /usage` adds `byPerson` totals; members get only their own. | P-TEAM2-6 | T |
| FR-TEAM2-7 | On "Restart to update" the app opens a small window ("Updating SmartyPrompts…", indeterminate progress) before quitting into the installer, and the installer is run non-silently with a progress bar (`quitAndInstall(false, true)`) on Windows. The app and gateway log each startup step with its duration to the app log. | P-TEAM2-7 | M |
