# SmartyPrompts: Technical Design (TRD)

Status: draft for Phase 7 · Last updated: 2026-12-01

How the [SRD](SRD.md) is met, starting from the 0.4.0 code. Each Phase 7 issue gets its own spec in
`docs/specs/` that refines the relevant section here; where a spec and this document disagree, the merged spec
wins and this document is updated.

## 1. Where we start (0.4.0)

| Area | Today | Module |
| --- | --- | --- |
| Gateway | HTTP + SSE on 127.0.0.1, one token, started by Electron | `server/src/http.ts`, `gateway.ts`, `app/src/main/gateway-process.ts` |
| Agent | Each turn handed to a provider: Claude Agent SDK, Codex, Cursor, Gemini, OpenAI-compatible, fake | `server/src/providers/` |
| Tools | Provider-specific (Claude cards/sandbox), local executor tools, connector tools | `providers/claude-*.ts`, `local/`, `connectors/tools.ts` |
| Computer | Podman/Docker container per bot, noVNC live view, sleep/wake; agent CLIs run inside over `exec -i` | `server/src/container/`, `computer.ts` |
| Integrations | Own catalog, OAuth (DCR), custom MCP | `server/src/connectors/` |
| Stores | JSON/JSONL files in `DATA_DIR`; keychain for keys; vault store | `transcript.ts`, `bots.ts`, `vault/`, `keychain.ts` |
| Client | React renderer in Electron; `window.desktop` bridge (IPC) to the gateway | `app/src/renderer`, `app/src/preload` |
| Contracts | One file | `server/src/types.ts` |

What carries over unchanged in spirit: the transcript model, cards and approvals, routines, rooms, vault,
search, usage, the provider contract tests, the design tokens and components.

## 2. Target architecture

```
packages/
  contracts/   shared types (moved from server/src/types.ts), API schemas, event types
  client/      typed gateway client: HTTP, SSE with resume, auth, offline queue (from server/src/client/)
  ui/          React screens and components (from app/src/renderer/src), platform-neutral
  emulators/   test emulators: models, sandboxes, catalogs, push (dev only)
server/        gateway: API, auth, stores, agent runtime, tools, providers (model, sandbox, integration)
app/           desktop shell (Electron): window, tray, local gateway process, updater, platform bridge
web/           web shell: Vite build of packages/ui + PWA manifest + service worker, served by the gateway
mobile/        mobile shell (Capacitor): iOS and Android projects, push, deep links, platform bridge
```

npm workspaces tie them together; every package keeps `node:test`, Biome and erasable TypeScript.

### 2.1 Platform bridge

The renderer stops calling `window.desktop` directly. `packages/ui` depends on one interface:

```ts
// packages/contracts/src/platform.ts
export interface Platform {
  readonly kind: "desktop" | "web" | "mobile";
  gateway(): GatewayClient;                    // from packages/client
  openExternal(url: string): Promise<void>;
  notify(n: LocalNotification): Promise<void>;
  pickFiles(opts: PickOptions): Promise<PickedFile[]>;
  share?(data: ShareData): Promise<void>;
  scanCode?(): Promise<string | undefined>;      // mobile: QR pairing
  window?: DesktopWindowControls;                // desktop only
  updates?: UpdateControls;                      // desktop only
  settings: LocalSettingsStore;                  // theme, last bot, onboarding
}
```

Each shell provides one implementation. Today's IPC methods map one to one onto `GatewayClient` calls (they
already proxy the gateway), so the move is mechanical; desktop-only calls move into the optional members.

### 2.2 Gateway: server first

- **Run modes:** `node server/src/main.ts` (and a container image), or started by the desktop app. The desktop
  app's first-run choice (P-PLAT-2) picks *This computer* (spawn or adopt a local gateway) or *My server* (store
  the address and a device token).
- **Background mode:** the local gateway may outlive the window (FR-GW-7): it runs as a detached child with a
  pid/lock file in `DATA_DIR`; the app adopts it on start; "Quit and stop bots" stops it.
- **API:** routes move under `/api/v1/…`; the existing routes keep their shapes. The web app is served from `/`.
- **Binding and TLS:** 127.0.0.1 by default. Remote use requires accounts and either a reverse proxy (Caddy
  example in `docs/self-host.md`) or built-in TLS with a provided certificate.

### 2.3 Accounts, devices and pairing

- **Store:** `node:sqlite` (built into Node; no new dependency) in `DATA_DIR/gateway.db` for accounts, sessions,
  devices, pairing codes and push registrations. Transcripts and the other stores stay files for now behind
  their existing interfaces (a later spec can move them).
- **Passwords:** `scrypt` from `node:crypto` (N=2^15, r=8, p=1, 16-byte salt).
- **Tokens:** 32 random bytes, base64url; stored as SHA-256; web uses an HttpOnly, SameSite=Strict cookie,
  desktop and mobile a bearer device token in the OS keychain / secure storage.
- **Pairing:** `POST /api/v1/pairing` (authenticated) returns `{code, expiresAt}`; the QR encodes
  `smartyprompts://pair?gateway=<url>&code=<code>`; `POST /api/v1/pairing/redeem` returns a device token.
- **Local mode:** a gateway with no accounts trusts the desktop app's launch token and paired devices only.

### 2.4 Agent runtime (Pi)

- **Library:** Pi's model layer and agent loop (`@mariozechner/pi-ai`, `@mariozechner/pi-agent-core`; exact
  versions pinned in the spec). It gives one tool-calling loop over many hosted APIs and any OpenAI-compatible
  server, with streaming, thinking levels and image tool results.
- **Placement:** a new provider `server/src/providers/pi.ts` implementing `AgentProvider`. It translates Pi
  events into `ProviderEvent`s, so the gateway, transcript and contract tests are unchanged (FR-AG-1).
- **Connections:** `ModelConnection {id, kind, baseUrl?, keyRef, models[]}` where `keyRef` points to the
  keychain; per-model capabilities `{images, thinking, contextLimit}`.
- **Roles:** `ModelRoles {main: ModelRef[], approval?: ModelRef, computerUse?: ModelRef[]}` at account level,
  overridable per bot and per routine. Fallback on retryable errors (429, 5xx, timeouts, context overflow).
- **Computer-use hand-off:** if `main` lacks `images`, the screen tools are replaced by `enter_computer_mode
  {goal}`; the runtime runs a nested loop on the computer-use model with the screen tools and returns its summary.
- **Pause and resume:** before an approval, question, takeover or secret wait, the loop stores a checkpoint
  (system prompt, message prefix, pending call id, pinned models) with the run; resume appends the result under
  the original call id (FR-AG-6).
- **Agent CLIs:** Claude, Codex and Cursor stay as providers; they run on the gateway host or in the "This
  computer" sandbox, not inside remote sandboxes.

### 2.5 Tool layer

`server/src/tools/` holds gateway tools as plain functions with a JSON schema, available to every model:

| Group | Tools |
| --- | --- |
| Shell and files | `run`, `read_file`, `write_file`, `edit_file`, `list_files` |
| Browser | `browser_navigate`, `browser_snapshot`, `browser_act` |
| Screen | `screenshot`, `click`, `type`, `key`, `scroll`, `drag` (batched actions) |
| Bot | `ask` (choice/form cards), `request_secret`, `use_vault_item`, `hand_off`, routines tools, connector tools |

Every tool call passes the approval policy first (grants, ask, automatic via the approval model) and runs with
an `AbortSignal`. Provider-specific tool shims (`claude-cards.ts`, `claude-sandbox.ts`) stay only for the CLI
providers.

### 2.6 Sandboxes

```ts
// packages/contracts/src/sandbox.ts
export interface SandboxProvider {
  readonly id: "docker" | "e2b" | "daytona" | "boat" | "local";
  ensure(bot: BotRef, signal: AbortSignal): Promise<SandboxHandle>;          // create or reconnect
  stop(h: SandboxHandle, signal: AbortSignal): Promise<void>;                 // keeps the workspace
  destroy(h: SandboxHandle, signal: AbortSignal): Promise<void>;
  exec(h: SandboxHandle, cmd: ExecRequest, out: ExecSink, signal: AbortSignal): Promise<ExecResult>;
  files: SandboxFiles;                                                        // list/read/write/import/export
  desktop?: SandboxDesktop;                                                   // observe, act, liveSession
  pageBrowser?: SandboxPageBrowser;                                           // DevTools-backed browser tools
}
```

- **Shared desktop image:** one Linux image (`container/`) with Xvfb, a window manager, Chromium with a
  persistent profile per bot, a VNC server and a small supervisor. Docker/Podman runs it directly; cloud
  providers boot it from their template/snapshot. Providers implement only `exec`, file paths and the screen
  URL; desktop and browser behavior is shared code in `server/src/sandbox/desktop.ts`.
- **Workspace store:** `DATA_DIR/workspaces/<bot>/` is the source of truth. `ensure` imports it; `stop` and
  every N minutes export changed files back (tar stream through `exec`). Switching provider = stop, export,
  ensure on the new one, import (FR-SB-4).
- **Screen gateway:** one WebSocket endpoint `/api/v1/bots/<id>/screen` proxies VNC with separate view and
  control capabilities (short-lived, revocable). Take control revokes the bot's control lease until Hand back.
- **Providers:** `docker.ts` (refactor of `container/`), `e2b.ts`, `daytona.ts`, `boat.ts`, `local.ts` (the
  local executor). Each passes `server/test/sandbox-contract.test.ts` against its emulator.

### 2.7 Integrations

```ts
// packages/contracts/src/integrations.ts
export interface IntegrationProvider {
  readonly id: "builtin" | "mcp" | "openapi" | "graphql" | "composio" | "pipedream";
  catalog?(query: CatalogQuery, signal: AbortSignal): Promise<CatalogApp[]>;
  connect(app: AppRef, account: AccountLabel, signal: AbortSignal): Promise<ConnectStep>;  // OAuth URL, form, or done
  tools(conn: ConnectionRef, signal: AbortSignal): Promise<ToolSpec[]>;
  call(conn: ConnectionRef, tool: string, args: unknown, signal: AbortSignal): Promise<ToolResult>;
}
```

- `builtin` and `mcp` wrap today's `connectors/` (hub, OAuth, store).
- `openapi` turns operations into tools (operationId, parameters, request body); `graphql` exposes `query`
  and `mutation` with the introspected schema in the tool description, mutations always ask.
- `composio` and `pipedream` use their APIs with the person's key; off unless a key is saved.
- Credentials go to the vault store; tool results pass the existing redaction before the model sees them.

### 2.8 Clients

- **UI package:** components and screens move from `app/src/renderer/src` to `packages/ui` unchanged; the
  responsive rules in `design/source/mobile/mobile.css` become real CSS in the components, with breakpoints as
  tokens (`--bp-phone: 640px`, `--bp-desktop: 1100px`).
- **Phone-only pieces:** drawer, bottom sheet, long press, full-screen panel, pull to refresh, safe areas.
- **Web:** Vite builds `packages/ui` with the web `Platform`; a service worker caches the shell; the gateway
  serves it with strict CSP.
- **Mobile:** Capacitor wraps the same build; plugins for push, secure storage, QR scanning, share sheet,
  deep links. Exact versions pinned in the mobile spec.
- **Push:** the gateway sends through a `PushSender` interface: `ntfy`/UnifiedPush (self-hostable, Android and
  web push), APNs and FCM (opt-in; required for iOS). Payloads hold only ids; the app fetches content.

### 2.9 Voice (#36)

`SpeechProvider` (speech to text, text to speech) with a local default (whisper.cpp server, Piper) and optional
hosted ones; a voice turn is a normal agent turn, so tools and approvals are unchanged. Realtime
speech-to-speech providers are optional and get a reduced tool set routed through the gateway.

## 3. Testing and verification

| Layer | What runs | Where | When |
| --- | --- | --- | --- |
| Unit and contract | stores, tools, providers vs contract suites | `node:test` | every PR |
| Agent loop | Pi provider against the model emulator, pause/resume, fallbacks, hand-off | `node:test` | every PR |
| Sandbox contract | each `SandboxProvider` against its emulator; Docker against a real container | `node:test` | PR (emulators), nightly (Docker) |
| Computer replay | scripted agent drives the shared desktop image against a local fixture site; screenshots and file state asserted | Docker | nightly, manual |
| Web | Playwright: core flows at three breakpoints, three engines | CI | every PR touching ui/web |
| Mobile | Maestro flows on Android emulator and iOS simulator; screenshots | CI (macOS for iOS) | nightly, PRs touching mobile |
| Desktop | smoke launch, `npm run review` captures | CI | every PR |
| Offline | the above with outbound network blocked except loopback | CI | nightly and release |
| Live | real model, real cloud sandbox, vision acceptance | local command | explicit only; "not run" without keys |

**Emulators** (`packages/emulators`):

- **emulate.dev** for third-party services it covers (OAuth providers and SaaS APIs used by integrations).
  Pinned per fixture; recorded responses kept in the repo.
- **Our own** where it doesn't: `model` (OpenAI-, Anthropic- and Gemini-compatible streaming, tool calls,
  images, scripted errors), `sandbox-e2b`, `sandbox-daytona`, `sandbox-boat` (their HTTP shapes backed by a local
  container or a fake file system), `catalog-composio`, `catalog-pipedream`, `push` (APNs/FCM/ntfy sinks).
- Each emulator replays fixtures, is deterministic, and has a drift test against one recorded real exchange.

## 4. Migration plan

1. **Packages (no behavior change):** add workspaces; move `types.ts` to `packages/contracts`, the gateway
   client to `packages/client`, the renderer to `packages/ui` behind `Platform`. All tests and screenshots
   unchanged.
2. **Server first:** `/api/v1`, `node:sqlite` accounts/devices/pairing, background local gateway, "choose a
   server" onboarding, desktop "connect to server".
3. **Pi provider and tools:** `providers/pi.ts`, `tools/`, model connections and roles, model emulator; make Pi
   the default for API models; CLI providers keep working.
4. **Sandboxes:** `SandboxProvider`, shared desktop module, workspace store, screen gateway; refactor
   `container/` into `docker.ts`; then E2B, Daytona, Boat with emulators; browser tools.
5. **Integrations:** `IntegrationProvider`; wrap `connectors/`; OpenAPI, GraphQL; Composio, Pipedream.
6. **Web:** web shell, PWA, Playwright.
7. **Mobile:** Capacitor shell, push, pairing, Maestro; signing (#119).
8. **Voice:** #36 on `SpeechProvider`.

Each step ends releasable; data migrations are versioned in `migrations.json` (as today).

## 5. Phase 7 issues (proposed)

| # | Issue | Step |
| --- | --- | --- |
| 7-1 | Workspaces and shared packages (contracts, client, ui) | 1 |
| 7-2 | Platform bridge; desktop implementation | 1 |
| 7-3 | API v1, standalone gateway, container image | 2 |
| 7-4 | Accounts, sessions, devices, pairing | 2 |
| 7-5 | Background local gateway; choose a server; connect to server | 2 |
| 7-6 | Model emulator | 3 |
| 7-7 | Pi provider, model connections, provider list | 3 |
| 7-8 | Gateway tool layer and approval policy for all models | 3 |
| 7-9 | Model roles: fallbacks, approval model, computer-use hand-off (folds in #81's live check) | 3 |
| 7-10 | SandboxProvider and contract tests; Docker/Podman provider | 4 |
| 7-11 | Shared desktop, screen gateway, Take control | 4 |
| 7-12 | Workspace store and provider switching | 4 |
| 7-13 | Browser tools | 4 |
| 7-14 | E2B, Daytona and Boat providers with emulators | 4 |
| 7-15 | IntegrationProvider; builtin and MCP wrapped | 5 |
| 7-16 | OpenAPI and GraphQL sources | 5 |
| 7-17 | Composio and Pipedream with emulators (emulate.dev where covered) | 5 |
| 7-18 | Responsive UI: breakpoints, drawer, sheets, long press | 6 |
| 7-19 | Web shell, PWA, Playwright | 6 |
| 7-20 | Mobile shell (Capacitor), pairing by QR, Maestro | 7 |
| 7-21 | Push (ntfy, APNs, FCM) | 7 |
| 7-22 | Offline CI and computer replay | all |
| #119 | Code signing: Windows, macOS, iOS, Android | 7 |
| #36 | Voice chat, local first | 8 |

## 6. Risks

| Risk | Mitigation |
| --- | --- |
| Moving the renderer into a package breaks the desktop app | Step 1 is behavior-free and gated by the existing screenshot review |
| Pi's API changes | Pin versions; the Pi provider is the only module that imports it; contract tests |
| Cloud sandboxes differ in desktop support | Shared desktop image; providers supply only exec, paths and screen URL; emulators per provider |
| iOS push needs Apple's service | Opt-in, off by default; in-app polling and local notifications otherwise |
| Accounts add attack surface | Bind to loopback without accounts; HTTPS required remotely; security review per spec |
| Scope | Each step is a minor release; voice and teams can slip without blocking 1.0 |

## 7. Phase 8 design

- **Memory** (`server/src/memory/`): JSONL store per bot plus `shared.jsonl`; simple keyword + recency ranking (no new dependency); a context block added by the Pi provider and the built-in loop within a token budget; tools in `server/src/tools/memory.ts` with approval `none` for recall and `ask`-free remember (refuses secrets).
- **Skills** (`server/src/skills/`): folders under `DATA_DIR/skills`; front matter `name`, `description` in `SKILL.md`; tools `list_skills`, `read_skill`, `save_skill` (save asks); the run's system prompt lists names and descriptions only.
- **Library** (`server/src/library/`): index file per bot over workspace files; tools `library_save` (page/doc/file/app) and `library_list`; routes to list, pin, open and share; pages served from `/api/v1/library/<bot>/<item>` into a sandboxed iframe (`sandbox="allow-scripts"`, CSP `default-src 'none'`, no same-origin).
- **Tasks and subagents** (`server/src/tasks/`): task and to-do entries in the transcript plus an index; tools `task_add`, `task_update`, `task_done`; subagents via `delegate {goal, tools[]}` starting a child run on the same bot with a restricted tool list and the parent's AbortSignal; child results become a `subagent_result` entry.
- **Teach a task**: desktop-only `Platform.recordScreen` (Electron `desktopCapturer`) writing frames at 1 fps to a temp folder; server route sends sampled frames to the computer-use model with a prompt to produce steps; draft skill card for review; save via `save_skill`.
- **UI** (`packages/ui`): bot panel tabs **Activity** (tasks, to-dos, subagents, routines) and **Library** (items with pins, full-screen viewer), Settings › Memory and Settings › Skills (reference/screens/27-skills.png), teach overlay and review card.

### Phase 8 issues (proposed)

| # | Issue |
| --- | --- |
| 8-1 | Memory store, tools and context |
| 8-2 | Skills library and tools |
| 8-3 | Library store, pages and share links |
| 8-4 | Tasks and to-dos |
| 8-5 | Subagents |
| 8-6 | Teach a task: recording and skill drafting |
| 8-7 | UI: Settings › Memory and Settings › Skills |
| 8-8 | UI: bot panel Activity and Library tabs, page viewer |
| 8-9 | UI: Teach a task overlay and review card |

## 8. Phase 9 design

- **Mailboxes** (`server/src/mail/`): store in `gateway.db`; IMAP through `imapflow` and parsing through `mailparser` (new, pinned: Node has no IMAP or MIME parser, and both are maintained and widely used); Gmail and Outlook through their REST APIs with connector tokens. A `MailSource` interface (`watch(signal, onMessage)`, `fetch(id)`) hides the kind. Tests use a local IMAP emulator and recorded Gmail and Graph fixtures.
- **Email trigger** (`server/src/routines/`): the trigger type and filter live on the routine; `scheduler.ts` gets a watcher per mailbox in use, shared by its routines; a seen-ID table gives dedupe and rate limits. The run prompt is built by one pure function that fences the email as untrusted.
- **Teams** (`server/src/auth/`, `server/src/teams/`): roles and invites in `gateway.db`; `access.ts` becomes the single `canSee/canEdit/canAdmin(person, resource)` check used by `http.ts` routes and SSE filters; a migration sets `ownerId` to the first owner and `visibility` to private. Per-person stores (memory, vault, connectors, mailboxes) take `personId` in their keys. Local mode (no accounts) behaves as today.
- **Docker** (`server/Dockerfile`, `infra/compose/`): a multi-stage image with the gateway and the built web client, non-root user, `DATA_DIR` volume; `release.yml` builds both architectures with Buildx and pushes to GHCR; `install.sh` is POSIX sh, checked by ShellCheck in CI.
- **Google and Microsoft** (`server/src/integrations/google/`, `.../microsoft/`): connector definitions on the existing connector hub and OAuth code; scopes asked per tool group; send and create tools use approval cards. The person registers their own OAuth app (setup steps in the connect dialog).
- **UI** (`packages/ui`): routine editor gains "When an email arrives"; Settings › Mailboxes; Settings › Team (people, roles, invites); share switch on bots and computers; author names in chats; sign-in from an invite link; catalog search and filters.

### Phase 9 issues (proposed)

| # | Issue |
| --- | --- |
| 9-1 (#280) | Mailboxes: store, IMAP/Gmail/Outlook sources, emulator |
| 9-2 (#281) | Email routine trigger: watcher, filters, dedupe, untrusted prompt |
| 9-3 (#282) | UI: Settings › Mailboxes and the email trigger in the routine editor |
| 9-4 (#283) | Teams: roles, invites and accounts |
| 9-5 (#284) | Teams: ownership, sharing and one access check |
| 9-6 (#285) | Teams: per-person memory, secrets, approvals and authors |
| 9-7 (#286) | UI: Settings › Team, invite sign-in, share switches, author names |
| 9-8 (#287) | Published Docker images, Compose file and installer |
| 9-9 (#288) | Self-hosting guide |
| 9-10 (#289) | Google connectors: Gmail, Calendar, Drive |
| 9-11 (#290) | Microsoft connectors: Outlook, Calendar, OneDrive |
| 9-12 (#291) | Integration catalog: one searchable list |

## 9. Phase 10 design

- **Bridge core** (`server/src/bridges/`): one `BridgeManager` starts and stops bridges from the store, owns
  links, the allow-list filter, dedupe and the outbound queue. Adapters implement one interface:
  `connect(signal, onEvent)`, `send(chatId, OutMessage)`, `edit(ref, OutMessage)`, `limits`. Adapters only turn
  platform traffic into `BridgeEvent`s (message, button press, edit, delete) and back; only the core talks to
  the gateway, which still alone writes transcript entries. Types live in `server/src/types.ts`.
- **Message mapping**: one pure function per direction per app (`toInbound`, `toMarkup`). Markdown is converted
  to Slack mrkdwn, Telegram HTML, Discord markdown and Teams markdown; splits respect each app's length limit
  (Slack 40,000, Telegram 4,096, Discord 2,000, Teams about 28 kB). Attachments are downloaded through the
  app's file API into the bot's workspace inbox, and outbound files use each app's upload call.
- **Streaming**: the core subscribes to the conversation's event stream and coalesces deltas into edits on a
  per-chat timer (FR-MSG-5); tool and status entries become a short "working…" line, not separate messages.
- **Approvals**: the core renders an approval card from the existing card type into an `OutMessage` with
  buttons whose payload is a short opaque ID mapped server-side to the approval; the text fallback parses
  `approve N` / `deny N`. The answer goes through the same approval route as the apps, after the allow-list
  and FR-TEAM-3 checks.
- **Adapters**:
  - Slack (`slack.ts`): `apps.connections.open` then a websocket; acknowledges each envelope; Web API for
    `chat.postMessage`, `chat.update`, `files.uploadV2`.
  - Telegram (`telegram.ts`): `getUpdates` with a 50 s timeout and offset; `sendMessage`, `editMessageText`,
    `answerCallbackQuery`, `sendDocument`.
  - Discord (`discord.ts`): gateway v10 with heartbeat, identify/resume and the message-content intent; REST for
    messages, edits and interaction replies.
  - Teams (`teams.ts`): an HTTP route in `http.ts` hands verified activities to the adapter; replies through
    the Bot Framework connector REST API with a client-credentials token. Needs `GATEWAY_PUBLIC_URL` over
    HTTPS and an Azure Bot registration; without them the Teams option explains why it cannot start.
- **Reconnect and rate limits**: one shared `backoff(signal)` helper and a per-bridge token bucket; HTTP 429
  and gateway rate-limit messages set the next allowed time. Every loop stops promptly on abort.
- **Dependencies**: none new. Node's built-in `WebSocket` and `fetch` cover Slack, Discord and Telegram;
  Bot Framework JWTs are checked with `node:crypto` against the published keys. Official SDKs were not chosen:
  they are large, pull many transitive dependencies and would hide the rate-limit and abort behaviour we
  must control.
- **Teams sharing**: bridges are resources in `access.ts` (`ownerId`, `visibility`); tokens are per-person vault
  entries. A run started from a bridge uses the memory and secrets of the linked person who sent the message.
- **UI** (`packages/ui`): Settings › Bridges (add, check, status, share switch, allow list, links from chats
  to bots); the bot's chat header shows where it is bridged.
- **Tests**: offline fake servers per app in `server/test/fakes/` (a Slack Socket Mode websocket and Web API,
  a Telegram Bot API, a Discord gateway and REST, a Bot Framework connector with a test signing key), driven by
  the `fake` provider. They cover mapping, splits, streaming edits, buttons and text approvals, allow-list
  drops, reconnect, resume, 429 handling and abort.

### Phase 10 issues (proposed)

| # | Issue |
| --- | --- |
| 10-1 (#318) | Bridge core: store, adapter interface, links, dedupe, reconnect |
| 10-2 (#319) | Bridge allow lists and access: people filter, team sharing, secrets |
| 10-3 (#320) | Bridge streaming replies and message mapping |
| 10-4 (#321) | Bridge approvals: in-chat buttons and text replies |
| 10-5 (#322) | Slack bridge (Socket Mode) |
| 10-6 (#323) | Telegram bridge (long polling) |
| 10-7 (#324) | Discord bridge (gateway) |
| 10-8 (#325) | Microsoft Teams bridge (Azure Bot, public URL) |
| 10-9 (#326) | UI: Settings › Bridges |
| 10-10 (#327) | Bridges setup guide |

## 10. Phase 11 design

Three adapters on the Phase 10 core (`server/src/bridges/`, `BridgeAdapter` / `AdapterFactory`), a small core
extension they share, and channel names for Slack and Discord.

- **Core** (11-1): `BRIDGE_KINDS` gains `whatsapp`, `matrix`, `signal`. `BridgeLimits` gains `buttons` and
  `buttonTitle`, so the approval renderer drops to the text line on apps without buttons (Signal, Matrix) or
  when a label won't fit. A new `WindowClosedError` lets an adapter refuse free-form sends; the core then asks
  the adapter for its notice (`windowNotice(chatId)`) and parks the reply until the chat's next inbound message.
  An optional `chatInfo(chatId, signal)` returns `{name, encrypted?}`; the core caches it per bridge (24 h,
  failures retried hourly). Webhook apps share one route, `POST /bridges/:id/:kind/webhook` (GET for
  verification), in `http.ts`; it hands the raw body and headers to the adapter's `webhook(req)`. Teams moves
  onto it unchanged. Types live in `server/src/types.ts`.
- **WhatsApp** (`whatsapp.ts`, 11-2): Meta's official Cloud API (Graph API, version pinned in one constant).
  Secrets: access token (a system-user token), app secret, verify token (generated by the gateway). Config:
  phone number ID, template name and language. Inbound: Meta posts to the webhook; the adapter checks
  `X-Hub-Signature-256` (HMAC-SHA256 of the raw body with the app secret, `timingSafeEqual`) before parsing,
  answers the GET handshake, and maps `messages` (text, image, document, audio, interactive button replies) to
  `BridgeEvent`s; status callbacks are ignored. Chat ID is the sender's `wa_id`; direct messages only.
  Outbound: `/{phone-number-id}/messages` for text, interactive `button` messages (3 buttons, 20-character
  titles: "Approve", "Deny") and media sent by ID after `/{phone-number-id}/media`; downloads resolve the media
  ID to a short-lived URL fetched with the token. Limits: 4,096 characters, `canEdit: false` (WhatsApp can't
  edit sent messages), so the core sends the final reply only, with a read receipt and typing indicator
  meanwhile.
  **The 24-hour window**: WhatsApp lets a business send free-form messages only within 24 hours of the
  person's last message. The adapter keeps each chat's last inbound time (persisted with the bridge's state).
  Outside the window it throws `WindowClosedError`, and the only thing it sends is the owner's approved template
  (once per closed window). For bots this means: a reply to a fresh message always goes through; a task that
  runs past 24 hours, a routine's result or an approval card arriving later is held, and the person sees only
  "your bot has something for you, reply to see it" (or nothing, if no template is set) until they write back.
  The UI and guide say so.
- **Matrix** (`matrix.ts`, 11-3): the client-server API against any homeserver, outbound only. Secret: access
  token; config: homeserver URL. One `/sync` long poll (`timeout=30000`, a filter for room messages, reactions,
  membership, `m.room.name` and `m.room.encryption`) with `next_batch` persisted after each batch is handed to
  the core, so restarts don't replay. Sends use `PUT /rooms/{room}/send/m.room.message/{txnId}` with
  deterministic transaction IDs, so retries can't double-post. Streaming edits are `m.replace` relations
  (`canEdit: true`, 1.5 s). Approvals: text, plus ✅ / ❌ reactions on the card message (the reaction is the
  answer, with the same allow-list and FR-TEAM-3 checks). Media: authenticated media
  `/_matrix/client/v1/media/download` with v3 fallback; upload with `/_matrix/media/v3/upload`.
  **No end-to-end encryption**, decided because it is not cheap: it needs the Olm/Megolm crypto (a native or
  WASM dependency of several MB), a persistent device-key store, key sharing and backup, and device
  verification UX; getting any of these wrong silently loses messages. Encrypted rooms are detected from room
  state, shown as unsupported in recent chats, and an invite to one gets one plain reply before leaving.
  Revisit if people need it.
- **Signal** (`signal.ts`, 11-4; compose 11-5): Signal has **no official bot API**. The bridge talks to the
  community signal-cli REST API server, which the owner runs beside the gateway, using a phone number linked
  as a secondary device. Config: server URL (default `http://signal-cli:8080`), the number. `/v1/about` checks
  the server; `/v1/qrcodelink` (proxied by the gateway) gives the QR code to link from the phone. In `json-rpc`
  mode the server streams messages on the `/v1/receive/{number}` websocket (Node's built-in `WebSocket`); sends
  go to `/v2/send` with base64 attachments; `PUT /v1/typing-indicator/{number}` while working. No buttons, no
  edits (final reply only), text approvals. Chat ID is the sender's number or `group.<id>`; sync messages from
  the linked number are dropped. The REST server has no authentication, so the compose service publishes no
  port and the adapter refuses other non-loopback URLs without an explicit override. Compose: a `signal-cli`
  service under the `signal` profile, image pinned to an exact tag, `MODE=json-rpc`, data in a named volume.
- **Channel names** (11-6): Slack `chatInfo` calls `conversations.info` (needs `channels:read`, `groups:read`,
  `im:read`, `mpim:read`) and `users.info` for DMs; Discord calls `GET /channels/{id}` (and the server name from
  the gateway's guild events). Missing scopes fall back to IDs without stopping the bridge.
- **UI** (`packages/ui`, 11-7): the add dialog's fields come from each factory's declared fields (secret or
  plain, hint, required), so the three apps need no special-case forms beyond WhatsApp's copyable webhook URL
  and verify token and Signal's QR step.
- **Dependencies**: none new. `fetch`, the built-in `WebSocket` and `node:crypto` (HMAC, `timingSafeEqual`)
  cover all three. Matrix E2EE was the only case that would need one, and it is out of scope. The Signal REST
  server is a container image, not a package dependency; its tag is pinned in compose.
- **Tests**: offline fakes in `server/test/fakes/`: a Graph API plus a signed-webhook sender (including bad
  signatures and a closed window), a Matrix homeserver (`/sync` batches, txn idempotency, encrypted rooms, 429
  `retry_after_ms`), a signal-cli REST server (websocket receive, send, sync messages), and `conversations.info`
  / `GET /channels` on the Slack and Discord fakes. All driven by the `fake` provider.

### Phase 11 issues (proposed)

| # | Issue |
| --- | --- |
| 11-1 (#351) | Bridge core for more apps: new kinds, button limits, closed windows, chat names, webhooks |
| 11-2 (#352) | WhatsApp bridge (Cloud API, webhook) |
| 11-3 (#353) | Matrix bridge (client-server API, /sync) |
| 11-4 (#354) | Signal bridge (signal-cli REST API) |
| 11-5 (#355) | Compose service for the Signal REST server |
| 11-6 (#356) | Slack and Discord channel names for recent chats and links |
| 11-7 (#357) | UI: Settings › Bridges fields for WhatsApp, Matrix and Signal |
| 11-8 (#358) | Bridges guide: WhatsApp, Matrix and Signal |

## 11. Phase 12 design

Builds on the existing resume path (#22: `Gateway.resumeRun`, `isLatestCutOff`, `RESUME_PROMPT`, provider
`checkpoint`/session). No new dependency.

- **Start-up** (12-1): `closeLeftovers` keeps its job but changes three rules: running tool steps become
  `unknown`; pending approval/choice cards of a cut run become `orphaned` instead of expired; the run entry gets
  `cutOff` as today. A new `resumeLeftovers()` runs after `main.ts` has registered providers and bridges: it
  collects candidates (FR-RUN-1), marks `autoResume: "tried"`, and calls `resumeRun` through a small queue (one
  per bot, 3 overall). `resumeRun` gains an `auto` option that writes the notice and builds the prompt from
  `RESUME_PROMPT` plus the unknown steps (FR-RUN-4).
- **Orphaned cards** (12-2): `Gateway.answerCard` sees `orphaned` and, instead of resolving an in-memory waiter
  (there is none after a restart), stores the decision and calls `resumeRun` with a prompt saying what was asked
  and what the person answered. Expiry after 7 days is checked on start and hourly.
- **Routines** (12-3): the scheduler skips a routine whose last run is cut off and pending auto-resume; the
  routine store adds a `resumed` event kind and follows the resumed run's `resumes` link for the outcome.
- **Bridges** (12-4): `BridgeManager` subscribes on start to runs with `resumes` whose original `user_message`
  has `via.bridgeId`; it opens a `ReplyStream` for that chat as `sink.ts` does for a new message.
- **App** (12-5): the notice, the `unknown` step state ("May not have finished"), orphaned cards rendered as
  normal pending cards, and the Settings switch (FR-RUN-7). Contracts in `server/src/types.ts`.
- **Tests** (12-6): a restart harness in `server/test/` that starts the gateway on a temp data dir, stops it at a
  scripted point of a `fake` provider run, starts it again and asserts the transcript (FR-RUN-8).

Risk: a provider whose saved session lost the last turn answers from the original message instead
(`resumeRun` already does this). Risk: a resume that crashes the gateway again; `autoResume: "tried"` stops the
loop.

## 12. Phase 13 design

An `email` adapter on the Phase 10 bridge core that reuses the #280 mailboxes.

- **Core** (13-1): `BridgeKind` `email`; the adapter factory resolves `mailboxId` through `mail/mailboxes.ts`
  (owner check as in `mail/routes.ts`). Receive: a `MailSource` watch loop (IMAP IDLE, or the Gmail/Outlook poll)
  filtered by recipient; dedupe by `Message-ID`; the bridge `state` keeps the last seen UID or history ID. Text
  extraction strips quotes (`On … wrote:`, `>` lines, Outlook's `From:` block) and signatures (`-- `).
- **Sending** (13-2): `mail/send.ts` with one `sendReply(mailbox, reply)` per kind. IMAP mailboxes add SMTP host
  and port to their settings; SMTP goes through `nodemailer` (new dependency, pinned: hand-writing SMTP with
  STARTTLS, auth and MIME is not worth the risk). Gmail builds an RFC 822 message and calls `messages.send` with
  the `threadId`; Outlook calls `/messages/{id}/reply`. Connectors ask for the send scope; old tokens are
  detected and flagged (FR-MAIL-6).
- **Safety** (13-3): allow list and authentication checks before anything reaches the gateway; loop guard
  (never answer our own `Message-ID` domain, `Auto-Submitted`, or more than 20 messages per thread per hour).
- **App and guide** (13-4): Settings › Bridges "Email" with mailbox picker, alias, the resulting address to copy,
  the ignored-senders log; IMAP mailbox form gains SMTP fields; `docs/bridges.md` section.

Risk: Gmail and Outlook show the alias mail in the owner's own inbox; the guide suggests a filter or a separate
mailbox. Risk: quoted-text stripping is heuristic; the full message is kept in the inbox file for the bot.

## 13. Phase 14 design

- **Team data** (14-1): `teams/info.ts` gains `name`, settings (`invitesByAdminsOnly`, `membersEditTeamBots`) and
  ownership transfer; `auth/store.ts` gains `lastActiveAt` (written by the auth middleware, throttled per person)
  and invite `expiresAt`, `role`, `email`. Invite emails go through `mail/send.ts` when the owner picks a
  sending mailbox for the team; otherwise the app shows a link per address.
- **Team bots and proposals** (14-2): `bots.ts` gains `team` and `ownerId`; a new `teams/proposals.ts` stores
  proposals in `gateway.db` and applies an approved one through the same code as a direct edit. Every bot-editing
  route checks `canEditDirectly(person, bot)`; otherwise it returns 202 with the proposal.
- **Memory and routines** (14-3): `memory/` adds the scope; prompts include team facts for everyone and personal
  facts for the person speaking. Routines get `forTeam`.
- **Usage** (14-4): `usage.ts` already records the person per run; add the `byPerson` rollup and the UI toggle
  (By bot / By person).
- **App** (14-5): Settings › Team page, invite dialog (emails or link, role, expiry), Team bots list, "Add to
  team" dialog, proposals list on a team bot with Approve / Reject, member-side "Proposed, waiting for review".
- **Updates and startup** (14-6): `updates.ts` shows the updating window and runs the installer with its own
  progress UI; `index.ts` and `server/src/main.ts` log `[startup] <step> <ms>`.
