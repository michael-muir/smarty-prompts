// HTTP API for the desktop client. Binds to localhost only, and refuses requests from web pages (see
// refuseForeignRequest).
//
//   GET   /health
//   GET   /computer                      {mode: "container", runtime} | {mode: "folder", reason}
//   GET   /computer/settings             {sleepAfterMinutes}  (15, 30, 60, 240 or null for never)
//   PUT   /computer/settings             {sleepAfterMinutes}
//   POST  /bots/:id/computer/touch       the live view is open: not idle
//   GET   /bots/:id/computer             {kind: "folder"} | {kind: "container", state, desktop?}
//   POST  /bots/:id/computer/wake        the same, after starting it (desktop: {url, password})
//   POST  /bots/:id/screen/view          {path, password, expiresAt, control: false}: a 60 s single-use view capability
//   POST  /bots/:id/screen/control       Take control, and a control capability (the bot's screen actions pause)
//   POST  /bots/:id/screen/handback      Hand back: control capabilities and sockets end
//   GET   /api/v1/bots/:id/screen?cap=   the WebSocket to the desktop (#167)
//   GET   /sandboxes                     {default, providers: [{id, label, needsKey, hasKey}]} (never a key) (#170)
//   PUT   /sandboxes/:vendor/key         {key} -> 204, saved in the secret store (never returned); DELETE -> 204
//   GET   /bots/:id/sandbox              {provider}
//   PUT   /bots/:id/sandbox              {provider} -> 200 {provider}, files moved; 400 with why; 409 running or moving
//   GET   /providers                     [{id, label, local, configured, needsKey, keySource}] (never a key)
//   GET   /providers/:id/models          {models}  (409 when not set up, 502 when it can't be reached)
//   PUT   /providers/:id/key             {key}  -> 204, saved in the OS keychain (never returned)
//   DELETE /providers/:id/key                   -> 204
//   POST  /providers/:id/test            {baseUrl?} -> {ok, models} or {ok: false, error}
//   GET   /search?q=                      each bot's latest message, and the messages that contain q
//   GET   /usage?days=7|30|90             token and cost totals per day and per bot
//   GET   /bots
//   POST  /bots                          {name, avatar?: {shape, color}}    -> 201 with the bot
//   PATCH /bots/:id                      {name?, provider?, model?, baseUrl?, pinned?, hidden?, avatar?, main?: true,
//                                         roles? (null clears), approvals? ("ask" | "automatic" | null)}
//   GET   /gateway/settings              {resumeAfterRestart}: gateway-wide switches (#369)
//   PUT   /gateway/settings              {resumeAfterRestart?} -> 200 the settings; 400 with why
//   GET   /models/roles                  {roles, approvals}: the account's model roles (#165)
//   PUT   /models/roles                  {roles? (null clears), approvals?} -> 200 {roles, approvals}; 400 with why
//   DELETE /bots/:id                                    -> 204; 409 for the main bot or while it's running
//   POST  /bots/:id/team                 {keepSecrets: boolean | names to keep} -> the bot, now a team bot (#399,
//                                        #412); by its owner
//   (a team bot's pinned and hidden are each person's own, #412: never a proposal)
//   GET   /bots/:id/secrets              {names}: the bot's secret names, never values; its owner only (#412)
//   GET   /bots/:id/proposals            a team bot's proposals (a member: their own)
//   POST  /bots/:id/memory/promote       {factIds} -> {memories}: the person's facts become the team bot's (#400)
//   GET   /bots/:id/memory?scope=team    {memories}: a team bot's team facts; its owner and admins only (#400)
//   POST  /bots/:id/memory/demote        {factIds} -> {memories}: team facts back to whoever saved them
//   DELETE /bots/:id/memory/:factId      -> 204: removes a team fact
//   POST  /bots/:id/proposals/:pid       {decision: "approve" | "reject"} -> approve: what the direct edit answers;
//                                        reject: {proposal}. On a team bot, a member's edit answers 202 {proposal}
//   GET   /bots/:id/transcript?since=N   entries changed after updatedSeq N
//   GET   /bots/:id/events?since=N       Server-Sent Events: backlog, then live entries, in updatedSeq order;
//                                        each event's id is its updatedSeq (Last-Event-ID resumes)
//   POST  /bots/:id/cards/:entryId       {answer}       -> 200; 400 with why it doesn't fit; 404 when not waiting
//   POST  /bots/:id/messages             {text, clientNonce?, threadId?, cardKinds?} -> 202 {entryId}; 409 while the bot is
//                                        busy; 400 when threadId isn't a message that can start a thread
//   POST  /bots/:id/interrupt                           -> 202, 409 when idle
//   POST  /bots/:id/runs/:runId/resume  {cardKinds?}    -> 202; 400 unless the latest cut-off run; 409 while busy
//   POST  /bots/:id/fresh                               -> 200, starts the conversation over; 409 while busy
//   POST  /bots/:id/rollback             {entryId}      -> 200 {text}; 400 unless a visible user message; 409 busy
//   POST  /bots/:id/entries/:entryId/reactions {emoji, on} -> 200 {reactions}; 400 unless a known emoji on a message
//   POST  /bots/:id/entries/:entryId/feedback  {vote}      -> 200 {feedback}; vote "up", "down" or null; bot replies
//   POST  /bots/:id/approvals/:entryId   {allow, reason?}
//
// Integrations (#171-#173), see integrations/routes.ts:
//   GET   /integrations/catalog?q=       every source's apps, each with its source
//   GET   /integrations/sources          the sources, and whether Composio and Pipedream have keys
//   GET   /integrations/connections      API sources and catalog connections, with allowed bots
//   POST  /integrations/connect          {app, account} -> the ConnectStep; 400 with why not
//   DELETE /integrations/connections/:provider/:id                -> 204
//   PUT   /integrations/connections/:provider/:id/bots {bots | null}
//   PUT   /integrations/connections/:provider/:id/shared {shared}  share with the team (#309); owners and admins
//   PUT   /integrations/keys/composio    {key}; PUT /integrations/keys/pipedream {clientId, clientSecret, projectId,
//                                         environment}; DELETE either -> 204. Keys are never sent back.
// Routines (#33). The webhooks themselves are on a listener of their own (createWebhookServer, below).
//   GET   /tasks/events                  every task change, as SSE `event: task-changed` {botId, task, removed?} (#259)
//   GET   /bots/:id/tasks                one bot's tasks and to-dos, open first
//   PATCH /bots/:id/tasks/:tid           {state: open|done|cancelled} -> the task
//   DELETE /bots/:id/tasks/:tid          -> 204
//   GET   /routines                      every bot's routines
//   GET   /memory                        {memories, off} (#256)
//   PATCH /memory/:id                    {text?, shared?: true} -> the memory; 400 for a secret
//   DELETE /memory/:id                   -> {ok: true}
//   PUT   /memory/bots/:botId            {enabled} -> {off}
//   GET   /skills                        [{slug, name, description, updatedAt}] (#257)
//   GET   /skills/:slug                  the skill with its instructions
//   PUT   /skills/:slug                  {name, description, instructions} -> the skill; 400 with why
//   DELETE /skills/:slug                 -> {ok: true}
//   GET   /bots/:id/routines             one bot's routines
//   POST  /bots/:id/routines             {name, prompt, schedule?, webhook?, email?} -> 201 with the routine; 400 why not
//                                         (email: {mailboxId, from: [address or @domain], subjectContains?,
//                                         saveAttachments?}, #281)
//   PATCH /bots/:id/routines/:rid        {name?, prompt?, schedule? (null removes it), webhook?, paused?, roles?,
//                                         email? (null removes it)}
//   DELETE /bots/:id/routines/:rid                      -> 204
//   POST  /bots/:id/routines/:rid/run                   -> 202 {runId}; 409 while the bot is busy
//   GET   /bots/:id/library                            the bot's Library items, pinned first (#258)
//   PATCH /bots/:id/library/:item  {pinned}             -> the item
//   DELETE /bots/:id/library/:item                      -> 204 (the workspace file stays)
//   GET   /bots/:id/library/:item/share                 -> {url}
//   POST  /bots/:id/library/:item/view                  -> {path}: a view link for the app's frame, 10 minutes (#263)
//   GET   /library/:botId/:item                         the item's content, sandboxed by its CSP (or ?view=)
//   PATCH /bots/:id/library/:item  {network}            the person lets the item use the internet (#274)
//   POST  /bots/:id/library/:item/public                -> {url, reachable, item}: a new public link, shown once
//   DELETE /bots/:id/library/:item/public               -> the item: its public link ends at once
//   GET   /public/library/:token                        the one item a public link opens, no sign-in, rate-limited
//
// Teach a task (#261). The frames go to the model teachInfo names and nowhere else.
//   GET   /bots/:id/teach                {model} or {model: null, reason}
//   POST  /bots/:id/teach/draft          {frames: base64[], mimeType, seconds, note?} -> {draft, model}; 502 on failure
//   POST  /bots/:id/teach/save           {name, description, steps} -> 201 {name}; 409 when the name is taken
//
// Connected apps (#34). Their sign-ins come back to /oauth/callback on the webhook listener, or on this listener
// through GATEWAY_PUBLIC_URL on a server (#306).
//   GET   /connectors                    every app with its status and tools (never a secret)
//   GET   /connectors/catalog            the hosted apps that sign in by themselves
//   POST  /connectors                    {name, catalogId?, transport, env?, headers?, bots?} -> 201
//   PATCH /connectors/:id                {name?, enabled?, bots?, permissions?, env?, headers?}
//   DELETE /connectors/:id                              -> 204, with its secrets and sign-in
//   POST  /connectors/:id/refresh                       -> the app, connected again with its tools listed
//   POST  /connectors/:id/sign-in                       -> {authorizeUrl} or {ready: true}; 502 when it can't start
//   POST  /connectors/:id/sign-out                      -> the app, signed out
//
// The vault (#35). No answer ever holds a password, card number or security code; bodies are never logged.
//   GET   /vault                         every item, as lists show it
//   GET   /vault/:id                     {item, details}: the private details the app shows for editing
//   POST  /vault                         VaultInput -> 201 the item
//   PUT   /vault/:id                     VaultInput (a missing password, number or code keeps the saved one)
//   DELETE /vault/:id                                   -> 204, with its secrets
//
// Mailboxes (#280). No answer holds a password, a token or where one is kept.
//   GET   /mailboxes                     the person's mailboxes
//   POST  /mailboxes                     {kind: "imap", address, host, port?, username?, password} | {kind: "gmail" |
//                                         "outlook", connectorId} -> 201 once it signs in; 400 bad input; 502 {error, reason}
//   POST  /mailboxes/:id/check           signs in again -> 200 the mailbox; 502 {error, reason}
//   PATCH /mailboxes/:id                 {smtpHost, smtpPort?} (IMAP, #385; empty host clears) -> 200 the mailbox
//   DELETE /mailboxes/:id                -> 204, with its password
//
// Messaging bridges (#318); no answer holds a token. See bridges/routes.ts.
//   GET   /bridges                       the bridges you can see, each with {status}
//   GET   /bridges/apps                  the apps this gateway can bridge, with their form fields (#351)
//   POST  /bridges                       {kind, name, secrets, config?, allow?} -> 201 once the app accepts them
//   PATCH /bridges/:id                   {name?, allow?, visibility?} (owner only)
//   PUT   /bridges/:id/people/:userId    claims an allowed platform user as you;  DELETE forgets it
//   POST  /bridges/:id/check             {secrets?, config?} -> checked again and restarted
//   DELETE /bridges/:id                  -> 204, with its tokens
//   PUT   /bridges/:id/links/:chatId     {botId, threadId?, chatName?};  DELETE unlinks
//   GET|POST /bridges/:id/:kind/webhook  the app's own calls (#351), no gateway token; the adapter checks them
//
// Group chats (#37). A room's chat works like a bot's: the same entries, stream and card answers.
//   GET   /rooms                         every room {id, name, botIds, leadId, createdAt, working}
//   POST  /rooms                         {name, botIds, leadId?} -> 201; 400 with why not
//   PATCH /rooms/:id                     {name?, botIds?, leadId?}
//   DELETE /rooms/:id                                   -> 204, with its chat; 409 while it's answering
//   GET   /rooms/:id/transcript?since=N, /rooms/:id/events?since=N
//   POST  /rooms/:id/messages            {text, clientNonce?, cardKinds?} -> 202 {entryId}; 409 while answering
//   POST  /rooms/:id/interrupt                          -> 202, 409 when idle
//   POST  /rooms/:id/approvals/:entryId, /choices/:entryId, /cards/:entryId   answers, as for a bot
//
// The local executor (#30): the helper on the user's computer pulls requests and sends results.
//   GET   /local/status                  {online, machine?: {name, platform, shell}}
//   POST  /local/hello                   {machineId, name, platform, shell, localRoot, capabilities} -> {session}
//   POST  /local/poll                    {session, ack}  -> {requests}, within 25 s; 409 for an old session
//   POST  /local/respond                 {session, frames} -> 204; 409 for an old session
//   PUT   /local/files/:requestId?session=   an upload's bytes  -> 200 {bytes}
//   GET   /local/files/:requestId?session=   a download's bytes
//   POST  /local/bye                     {session} -> 204

import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";
import { isApprovalMode, parseRoles, type RolesStore } from "./agent/roles-store.ts";
import {
  canChangeGateway,
  canChangeRoles,
  canEditDirectly,
  canManageTeam,
  decideAccess,
  isPublicRoute,
  personOf,
  TeamAccess,
  type Who,
} from "./auth/access.ts";
import { SignInLimiter } from "./auth/limits.ts";
import { hashPassword, passwordProblem, verifyPassword } from "./auth/passwords.ts";
import { AuthError, type AuthStore, type BotPrefs, COOKIE_SESSION_MS } from "./auth/store.ts";
import type { BotRegistry } from "./bots.ts";
import type { BridgeManager } from "./bridges/manager.ts";
import { bridgeRoute } from "./bridges/routes.ts";
import type { BridgeStore } from "./bridges/store.ts";
import type { ComputerManager } from "./computer.ts";
import type { ConnectorHub } from "./connectors/hub.ts";
import { CALLBACK_PATH } from "./connectors/oauth.ts";
import { ConnectorError, type ConnectorStore } from "./connectors/store.ts";
import { CATALOG, catalogEntry } from "./connectors/tools.ts";
import type { ComputerSettingsStore } from "./container/sleep.ts";
import { NotConfiguredError } from "./errors.ts";
import {
  BotBusyError,
  type BotChange,
  BotFilesError,
  BotNotFoundError,
  BotRuleError,
  type Gateway,
} from "./gateway.ts";
import type { GatewaySettingsStore } from "./gateway-settings.ts";
import type { OwnAppIntegrations } from "./integrations/own-app/provider.ts";
import { type IntegrationRouteDeps, integrationRoute } from "./integrations/routes.ts";
import { acceptsKey, type Credentials, KeyStoreUnavailableError, needsKey } from "./keys.ts";
import { botLibraryRoute, type LibraryResponse, PublicRateLimit, servedItem, ViewTokens } from "./library/routes.ts";
import type { LibraryStore } from "./library/store.ts";
import { FileRefused, type LocalExecutor } from "./local/executor.ts";
import type { MailDeps } from "./mail/mailboxes.ts";
import { mailRoute } from "./mail/routes.ts";
import { memoryRoute } from "./memory/routes.ts";
import { MemoryError, type MemoryStore } from "./memory/store.ts";
import { ModelLists } from "./model-lists.ts";
import type { ProviderRegistry } from "./providers/index.ts";
import { parseApnsCredentials } from "./push/apns.ts";
import { parseFcmCredentials } from "./push/fcm.ts";
import { endpointProblem } from "./push/ntfy.ts";
import { APNS_SECRET, FCM_SECRET, PUSH_KINDS } from "./push/types.ts";
import { RoomError, roomLog } from "./rooms/store.ts";
import { RoutineError, type RoutineStore } from "./routines/store.ts";
import type { ControlLeases } from "./sandbox/desktop.ts";
import { isSandboxVendor, SandboxBusyError, SandboxChoiceError, type SandboxRegistry } from "./sandbox/registry.ts";
import type { ScreenGateway } from "./sandbox/screen.ts";
import { MAX_QUERY, searchTranscripts } from "./search.ts";
import { type SecretStore, SecretStoreUnavailableError } from "./secrets.ts";
import { skillsRoute } from "./skills/routes.ts";
import type { SkillStore } from "./skills/store.ts";
import { botTasksRoute, streamTaskChanges } from "./tasks/routes.ts";
import type { TaskStore } from "./tasks/store.ts";
import { MAX_TEACH_BODY, type TeachRouteDeps, teachRoute } from "./teach/routes.ts";
import { type DataOwner, dataOwner, mailboxKey, owns } from "./teams/owner.ts";
import type { ProposalStore } from "./teams/proposals.ts";
import { teamRoute } from "./teams/routes.ts";
import type { TranscriptStore } from "./transcript.ts";
import {
  type Account,
  type AvatarColor,
  type AvatarShape,
  type Bot,
  type BotActivity,
  type BotComputerStatus,
  type ComputerStatus,
  type ConnectorChange,
  DEVICE_PLATFORMS,
  type DevicePlatform,
  type EmailTrigger,
  isAvatarColor,
  isAvatarShape,
  isCardKind,
  isProviderId,
  type LocalFrame,
  type LocalHello,
  MAX_BOT_NAME,
  type NewConnector,
  type OwnedKind,
  type PairingOffer,
  type Proposal,
  type ProviderSummary,
  type PublicBot,
  type PublicRoom,
  ROLES,
  type RoomChange,
  type Routine,
  type RoutineChange,
  TOOL_PERMISSIONS,
  type ToolPermission,
  type TranscriptEntry,
  VAULT_KINDS,
  type VaultInput,
  type VaultKind,
  VISIBILITIES,
} from "./types.ts";
import { summarizeUsage, USAGE_PERIODS } from "./usage.ts";
import { VaultError, type VaultStore } from "./vault/store.ts";
import { type VoiceRouteDeps, voiceRoute } from "./voice/routes.ts";
import { parseBotVoice } from "./voice/settings.ts";
import { MAX_AUDIO_BYTES } from "./voice/types.ts";
import { apiPath, serveWeb } from "./web-static.ts";

const MAX_BODY = 1_000_000;
const TOO_LARGE = "Request body too large";
const HEARTBEAT_MS = 15_000;

/** One cursor value; missing, empty or unusable means none. */
function parseCursor(value: string | string[] | undefined | null): number | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  if (raw === undefined || raw === null || raw.trim() === "") return undefined;
  const n = Number(raw);
  return Number.isInteger(n) && n >= -1 ? n : undefined;
}

/**
 * Where a transcript read resumes. A browser EventSource reconnects to the same URL (same ?since=) but adds
 * Last-Event-ID, so the further of the two wins; with neither, from the start.
 */
function cursorFrom(since: string | null, lastEventId: string | string[] | undefined): number {
  const a = parseCursor(since);
  const b = parseCursor(lastEventId);
  return Math.max(a ?? -1, b ?? -1);
}

export interface HttpDeps {
  gateway: Gateway;
  bots: BotRegistry;
  store: TranscriptStore;
  providers: ProviderRegistry;
  credentials: Credentials;
  token?: string;
  /** How often the event stream sends a heartbeat comment. */
  heartbeatMs?: number;
  /** Extra browser origins allowed to call the API (loopback origins always are). */
  allowedOrigins?: string[];
  /** Recent model lists; one is made from `providers` when not given. */
  modelLists?: ModelLists;
  /** Which kind of computer bots get (#100), for Settings. */
  computerStatus?: ComputerStatus;
  /** Bots' computers, for their status and desktops (#106). */
  computers?: ComputerManager;
  /** The screen gateway and who controls each bot's screen (#167). */
  screen?: { gateway: ScreenGateway; leases: ControlLeases };
  /** Each bot's sandbox provider and the cloud vendors' keys (#170). */
  sandboxes?: SandboxRegistry;
  /** Where APNs and FCM credentials are kept (#177). */
  pushSecrets?: SecretStore;
  /** Voice (#36): settings, speech providers and the secret store for the hosted key. */
  voice?: Omit<VoiceRouteDeps, "bot" | "send">;
  /** Teach a task (#261): the model that sees a recording, and where reviewed skills are saved. */
  teach?: Omit<TeachRouteDeps, "bot">;
  /** The computer settings (#29): how long an idle computer waits before it sleeps. */
  computerSettings?: ComputerSettingsStore;
  /** Gateway-wide switches (#369), such as resuming runs after a restart. */
  gatewaySettings?: GatewaySettingsStore;
  /** Account-level model roles and approval mode (#165). */
  modelRoles?: RolesStore;
  /** Requests for the user's own computer, and its helper's answers (#30). */
  local?: LocalExecutor;
  /** Each bot's tasks and to-dos (#259). */
  tasks?: TaskStore;
  /** Routines (#33), and where their webhooks listen ("http://127.0.0.1:<port>") once they do. */
  routines?: RoutineStore;
  /** Each bot's Library (#258). */
  library?: LibraryStore;
  /** Memory (#256), and each bot's secret values so an edit can't save one. */
  memory?: { store: MemoryStore; secrets(botId: string): Readonly<Record<string, string>> };
  /** Skills (#257), shared by every bot. */
  skills?: SkillStore;
  webhookBase?: () => string | undefined;
  /** Connected apps (#34). */
  connectors?: { store: ConnectorStore; hub: ConnectorHub };
  /** Every source of connected apps, for the /integrations routes (#171-#173). */
  integrations?: Omit<IntegrationRouteDeps, "isBot">;
  /** The vault (#35). */
  vault?: VaultStore;
  /** Mailboxes routines can watch (#280). */
  mail?: MailDeps;
  /** Messaging bridges (#318). */
  bridges?: { manager: BridgeManager; store: BridgeStore };
  /** The web app's build, served at / (#159). */
  webDir?: string;
  /** Accounts, sessions, devices and pairing (#160). */
  auth?: AuthStore;
  /** Members' proposed changes to team bots (#399). */
  proposals?: ProposalStore;
  /** Tells a proposer their proposal was decided (#399). */
  onProposalDecided?: (proposal: Proposal) => void;
  /** Google and Microsoft, whose sign-ins come back to /oauth/callback here when publicUrl is set (#306). */
  oauthApps?: readonly Pick<OwnAppIntegrations, "owns" | "finishSignIn">[];
  /** Where people reach this gateway from other devices ("https://…"): its host is accepted, and pairing links use it. */
  publicUrl?: string;
  /** Stops the gateway: POST /gateway/shutdown, for the app that launched it (issue 161). */
  onShutdown?: () => void;
  /** Sign-in attempts; one is made when not given. */
  signInLimiter?: SignInLimiter;
  /** The limit on public Library links (#274); tests pass their own clock. */
  publicRate?: PublicRateLimit;
}

/** The deps a request sees: the model lists, the sign-in limiter and the open responses are always there. */
type Deps = HttpDeps & {
  modelLists: ModelLists;
  limiter: SignInLimiter;
  open: OpenResponses;
  views: ViewTokens;
  publicRate: PublicRateLimit;
};

/** Responses (streams included) still open, by the session that made them, so revoking a session ends them. */
class OpenResponses {
  private readonly bySession = new Map<string, Set<ServerResponse>>();

  track(sessionId: string, res: ServerResponse): void {
    let set = this.bySession.get(sessionId);
    if (!set) {
      set = new Set();
      this.bySession.set(sessionId, set);
    }
    const s = set;
    s.add(res);
    res.on("close", () => {
      s.delete(res);
      if (s.size === 0 && this.bySession.get(sessionId) === s) this.bySession.delete(sessionId);
    });
  }

  /** Ends what the sessions still have open, except `keep` (the request doing the revoking). */
  end(sessionIds: string[], keep?: ServerResponse): void {
    for (const id of sessionIds) {
      for (const res of this.bySession.get(id) ?? []) if (res !== keep) res.destroy();
    }
  }
}

export function createHttpServer(given: HttpDeps): Server {
  const deps: Deps = {
    ...given,
    modelLists: given.modelLists ?? new ModelLists(given.providers),
    limiter: given.signInLimiter ?? new SignInLimiter(),
    open: new OpenResponses(),
    views: new ViewTokens(),
    publicRate: given.publicRate ?? new PublicRateLimit(),
  };
  const publicHost = hostOf(given.publicUrl);
  const allowedOrigins = [
    ...(deps.allowedOrigins ?? []),
    ...(given.publicUrl ? [new URL(given.publicUrl).origin] : []),
  ];
  const server = createServer((req, res) => {
    // The phone app (issue 176) is on its own origin and signs in with a device token, never a cookie.
    const app = appOriginCheck(req);
    if (app === "preflight") return answerPreflight(req, res);
    if (app === "refused") return send(res, 403, { error: "The phone app signs in with its device token." });
    const refused = refuseForeignRequest(
      app === "app" ? withoutOrigin(req) : req,
      allowedOrigins,
      publicHost ? [publicHost] : [],
    );
    if (refused) return send(res, 403, { error: refused });
    if (app === "app") {
      const origin = req.headers.origin;
      if (origin) res.setHeader("access-control-allow-origin", origin);
      res.setHeader("vary", "Origin");
    }
    handle(req, res, deps).catch((err) => {
      console.error(err);
      if (!res.headersSent) send(res, 500, { error: "Internal error" });
      else res.end();
    });
  });
  // The screen WebSocket (#167): its capability is its authorization, so it needs no bearer token.
  server.on("upgrade", (req, socket, head) => {
    const refused = refuseForeignRequest(req, allowedOrigins, publicHost ? [publicHost] : []);
    if (refused || !deps.screen) {
      socket.end(
        `HTTP/1.1 ${refused ? "403 Forbidden" : "404 Not Found"}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
      );
      return;
    }
    deps.screen.gateway.handleUpgrade(req, socket, head);
  });
  return server;
}

async function handle(req: IncomingMessage, res: ServerResponse, d: Deps): Promise<void> {
  // The web app loads before it has a token, so its files come first; they are public by design.
  if (d.webDir && (await serveWeb(req, res, d.webDir))) return;
  const url = new URL(req.url ?? "/", "http://localhost");
  // /api/v1/… is the versioned API; the unprefixed paths stay as aliases until every client moves (#159).
  url.pathname = apiPath(url.pathname);
  const parts = url.pathname.split("/").filter(Boolean);
  const method = req.method ?? "GET";

  // A Library view link (#263): its capability is its authorization, for one item, for a few minutes.
  const view = url.searchParams.get("view");
  if (view && method === "GET" && parts[0] === "library" && parts.length === 3 && d.library) {
    const [, botId, itemId] = parts;
    if (botId && itemId && d.bots.get(botId) && d.views.allows(view, botId, itemId)) {
      return sendLibrary(res, servedItem(d.library, botId, itemId, true));
    }
    return send(res, 401, { error: "This link has expired. Open the item again." });
  }
  // A public link (#274): its 256-bit token is its authorization, for one item, until the person turns it off.
  if (parts[0] === "public" && parts[1] === "library") {
    const wait = d.publicRate.take(req.socket.remoteAddress ?? "");
    if (wait > 0) {
      res.setHeader("retry-after", String(wait));
      return send(res, 429, { error: "Too many requests. Try again in a minute." });
    }
    const token = method === "GET" && parts.length === 3 ? parts[2] : undefined;
    const link = token && d.library ? d.library.publicItem(token) : undefined;
    // The link works only while the person who made it can still see the item (#284).
    const by = link ? d.library?.get(link.botId, link.itemId)?.publicLink?.by : undefined;
    if (!link || !d.library || !d.bots.get(link.botId) || !makerSees(d, by, link.botId, link.itemId))
      return send(res, 404, { error: "This link doesn't work any more." });
    return sendLibrary(res, servedItem(d.library, link.botId, link.itemId));
  }
  // Apps that call the gateway (#351): POST (and GET, for a verification handshake) to /bridges/:id/:kind/webhook.
  // No gateway token: the adapter checks the app's own signature or JWT on the raw body. Teams (#325) also keeps
  // its first address, /bridges/:id/teams/messages, which Azure Bots are already set up with.
  const webhookPath =
    parts.length === 4 &&
    parts[0] === "bridges" &&
    (parts[3] === "webhook" || (parts[2] === "teams" && parts[3] === "messages" && method === "POST"));
  if (webhookPath && (method === "POST" || method === "GET")) {
    const id = parts[1] ?? "";
    const kind = parts[2] ?? "";
    if (!d.bridges) return send(res, 404, { error: "There's no such bridge." });
    const r = await d.bridges.manager.webhook(id, kind, {
      method,
      headers: plainHeaders(req),
      query: Object.fromEntries([...new Set(url.searchParams.keys())].map((k) => [k, url.searchParams.get(k) ?? ""])),
      body: method === "POST" ? await readRaw(req) : new Uint8Array(),
    });
    if (r.text !== undefined) {
      res.writeHead(r.status, { "content-type": "text/plain; charset=utf-8" });
      res.end(r.text);
      return;
    }
    return send(res, r.status, r.body ?? {});
  }
  const bearer = bearerOf(req);
  const cookie = cookieOf(req, SESSION_COOKIE);
  // A sign-in coming back through the public address (#306): its state is the capability, and a browser signed in
  // as someone else can't finish it.
  if (url.pathname === CALLBACK_PATH && d.publicUrl && (d.connectors || d.oauthApps?.length)) {
    const session = cookie && d.auth ? d.auth.sessionFor(cookie, "cookie") : undefined;
    return answerOAuthCallback(
      req,
      res,
      url,
      { ...(d.connectors ? { connectors: d.connectors } : {}), ...(d.oauthApps ? { ownApps: d.oauthApps } : {}) },
      session?.accountId,
    );
  }
  const access = decideAccess({
    method,
    path: url.pathname,
    launchTokenSet: d.token !== undefined,
    launchTokenMatches: d.token !== undefined && bearer !== undefined && sameSecret(bearer, d.token),
    bearerGiven: bearer !== undefined,
    deviceSession: bearer && d.auth ? d.auth.sessionFor(bearer, "device") : undefined,
    cookieSession: cookie && d.auth ? d.auth.sessionFor(cookie, "cookie") : undefined,
    csrfHeader: req.headers["x-smartyprompts"] === "1",
    fromLoopback: fromLoopback(req),
    accountsExist: d.auth?.hasAccount() ?? false,
  });
  if (!access.allowed) return send(res, access.status, { error: access.error });
  const who = access.who;
  if (who.kind === "session") d.open.track(who.session.id, res);
  if (method === "POST" && url.pathname === "/gateway/shutdown") {
    // Only the app that launched this gateway (its launch token): an account or a device can't stop it.
    if (who.kind !== "launch" || !d.onShutdown)
      return send(res, 403, { error: "Only the app that started the gateway can stop it." });
    send(res, 202, { ok: true });
    d.onShutdown();
    return;
  }
  if (parts[0] === "auth" || parts[0] === "devices" || parts[0] === "pairing" || parts[0] === "team") {
    return handleAuth(req, res, d, who, parts, method);
  }

  if (method === "GET" && url.pathname === "/health") return send(res, 200, { ok: true });

  // Teams (#284): every route below decides through this one check, `acl`.
  const person = personOf(who, (id) => d.auth?.account(id)?.role);
  if (!person) return send(res, 401, { error: "Unauthorized" });
  const acl = new TeamAccess(person, d.auth);
  const nope = () => send(res, 403, { error: "You don't have permission to change that." });
  if (isGatewaySetting(parts, url.pathname, method) && !canChangeGateway(person)) {
    return send(res, 403, { error: "Only the team's owner and admins can change gateway settings." });
  }
  // The computer the desktop app connects (#30) is its owner's.
  if (parts[0] === "local" && person.kind === "person" && person.role !== "owner") return nope();
  // Whose memory, vault and connected apps this request sees (#285), and who a message is from.
  const owner = dataOwner(person.kind === "person" ? person.id : undefined, d.auth?.unrecordedOwnerId());
  const authorId = acl.ownerForNew() ?? undefined;

  if (parts[0] === "local") return handleLocal(req, res, d, url, parts, method);
  if (url.pathname === "/computer/settings" && (method === "GET" || method === "PUT")) {
    if (!d.computerSettings) return send(res, 404, { error: "There are no computer settings here." });
    if (method === "GET") return send(res, 200, d.computerSettings.get());
    const body = await readJson(req);
    try {
      return send(res, 200, d.computerSettings.set({ sleepAfterMinutes: body.sleepAfterMinutes }));
    } catch (err) {
      return send(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
  }
  if (url.pathname === "/gateway/settings" && (method === "GET" || method === "PUT")) {
    if (!d.gatewaySettings) return send(res, 404, { error: "There are no gateway settings here." });
    if (method === "GET") return send(res, 200, d.gatewaySettings.get());
    const next = d.gatewaySettings.update(await readJson(req));
    return typeof next === "string" ? send(res, 400, { error: next }) : send(res, 200, next);
  }
  if (url.pathname === "/models/roles" && (method === "GET" || method === "PUT")) {
    if (!d.modelRoles) return send(res, 404, { error: "There are no model roles here." });
    if (method === "GET") return send(res, 200, d.modelRoles.get());
    const body = await readJson(req);
    const current = d.modelRoles.get();
    const roles = body.roles === undefined ? current.roles : body.roles === null ? {} : parseRoles(body.roles);
    if (typeof roles === "string") return send(res, 400, { error: roles });
    if (body.approvals !== undefined && !isApprovalMode(body.approvals)) {
      return send(res, 400, { error: 'approvals must be "ask" or "automatic"' });
    }
    const next = { roles, approvals: isApprovalMode(body.approvals) ? body.approvals : current.approvals };
    d.modelRoles.set(next);
    return send(res, 200, next);
  }
  if (method === "GET" && url.pathname === "/computer") {
    return send(res, 200, d.computerStatus ?? { mode: "folder", reason: "containers aren't set up" });
  }
  if (parts[0] === "providers") return handleProviders(req, res, parts, method, d);
  if (parts[0] === "integrations") {
    if (!d.integrations) return send(res, 404, { error: "There are no integrations here." });
    const r = await integrationRoute(
      {
        ...d.integrations,
        isBot: (id) => d.bots.get(id) !== undefined && acl.bot(id),
        seesBot: (id) => acl.bot(id),
        ...(person.kind === "person" ? { by: person.id } : {}),
      },
      method,
      parts.slice(1),
      url.searchParams,
      () => readJson(req),
      AbortSignal.timeout(60_000),
    );
    if (!r) return send(res, 404, { error: "Not found" });
    if (r.status === 204) {
      res.writeHead(204).end();
      return;
    }
    return send(res, r.status, r.body);
  }
  if (parts[0] === "sandboxes") return handleSandboxes(req, res, d, parts, method);
  if (parts[0] === "push") return handlePushSettings(req, res, parts, method, d);
  // Voice (#36): /voice/…, and a voice turn at /bots/:id/voice.
  const voiceTurn = parts[0] === "bots" && parts[2] === "voice" && parts.length === 3 && parts[1];
  if (parts[0] === "voice" || voiceTurn) {
    if (!d.voice) return send(res, 404, { error: "Voice isn't available here." });
    const r = await voiceRoute(
      {
        ...d.voice,
        bot: (id) => (acl.bot(id) ? d.bots.get(id) : undefined),
        send: async (botId, text) => {
          const { entry, done } = await d.gateway.sendMessage(botId, text, undefined, undefined, [], authorId);
          done.catch((err: unknown) => console.error(`${botId}'s voice turn failed:`, err));
          return { entryId: entry.id };
        },
      },
      method,
      voiceTurn ? ["turn", voiceTurn] : parts.slice(1),
      url.searchParams,
      { json: () => readJson(req), audio: () => readAudio(req) },
      AbortSignal.timeout(120_000),
    ).catch((err: unknown) => {
      if (err instanceof BotBusyError) return { status: 409, body: { error: err.message } };
      if (err instanceof AudioError) return { status: err.status, body: { error: err.message } };
      throw err;
    });
    if (!r) return send(res, 404, { error: "Not found" });
    if ("stream" in r) {
      res.writeHead(200, { "content-type": r.contentType, "cache-control": "no-store" });
      // Streamed through as it comes, so playback can start before the engine finishes.
      for await (const chunk of r.stream) {
        if (res.destroyed) break;
        res.write(chunk);
      }
      res.end();
      return;
    }
    if (r.status === 204) {
      res.writeHead(204).end();
      return;
    }
    return send(res, r.status, r.body);
  }
  // A Library item (#258), sandboxed: this is the share link, open to anyone with access to this gateway.
  if (parts[0] === "library" && parts.length === 3 && method === "GET") {
    const [, botId, itemId] = parts;
    if (!d.library || !botId || !itemId || !d.bots.get(botId) || !acl.libraryItem(botId, itemId)) {
      return send(res, 404, { error: "Not found" });
    }
    return sendLibrary(res, servedItem(d.library, botId, itemId));
  }
  // Teach a task (#261): /bots/:id/teach, /teach/draft, /teach/save.
  if (parts[0] === "bots" && parts[1] && parts[2] === "teach" && parts.length <= 4) {
    if (!d.teach) return send(res, 404, { error: "Teaching tasks isn't available here." });
    if (!acl.bot(parts[1])) return send(res, 404, { error: "Unknown bot" });
    if (!acl.bot(parts[1], "edit")) return nope();
    const gone = new AbortController();
    res.on("close", () => gone.abort());
    const r = await teachRoute(
      { ...d.teach, bot: (id) => d.bots.get(id) },
      method,
      parts[1],
      parts.slice(3),
      () => readJson(req, MAX_TEACH_BODY),
      AbortSignal.any([gone.signal, AbortSignal.timeout(5 * 60_000)]),
    ).catch((err: unknown) => {
      if (err instanceof Error && err.message === TOO_LARGE) {
        return { status: 413, body: { error: "That recording is too large to send." } };
      }
      throw err;
    });
    if (!r) return send(res, 404, { error: "Not found" });
    return send(res, r.status, r.body);
  }
  if (parts[0] === "activity" && parts.length === 1 && method === "GET") return streamActivity(res, d, acl);
  if (parts[0] === "tasks" && parts[1] === "events" && parts.length === 2 && method === "GET") {
    if (!d.tasks) return send(res, 404, { error: "There are no tasks here." });
    // Checked on every change, so a bot made private stops showing at once.
    return streamTaskChanges(res, d.tasks, d.heartbeatMs ?? HEARTBEAT_MS, (botId) => acl.bot(botId));
  }
  if (parts[0] === "search" && parts.length === 1 && method === "GET") {
    const q = url.searchParams.get("q") ?? "";
    if (q.length > MAX_QUERY) return send(res, 400, { error: `Search for at most ${MAX_QUERY} characters` });
    // Hidden bots aren't in the palette: their hits would take places in the results and then be dropped.
    const bots = d.bots.list().filter((b) => !b.hidden && acl.bot(b.id));
    const entries = new Map(bots.map((b) => [b.id, d.store.list(b.id)]));
    return send(
      res,
      200,
      searchTranscripts(
        bots.map((b) => b.id),
        entries,
        q,
      ),
    );
  }
  if (parts[0] === "usage" && parts.length === 1 && method === "GET") {
    const days = Number(url.searchParams.get("days") ?? 7);
    if (!(USAGE_PERIODS as readonly number[]).includes(days))
      return send(res, 400, { error: "days must be 7, 30 or 90" });
    const bots = d.bots.list().filter((b) => acl.bot(b.id));
    // Owners and admins see everyone's usage; a member sees only their own (#401).
    const person = acl.person;
    const onlyPerson = person.kind === "person" && person.role === "member" ? person.id : undefined;
    const summary = summarizeUsage(
      bots.flatMap((b) => d.store.list(b.id)),
      { days, now: new Date(), ownerId: d.auth?.ownerId(), ...(onlyPerson ? { onlyPerson } : {}) },
    );
    return send(res, 200, summary);
  }
  if (parts[0] === "connectors") return handleConnectors(req, res, d, parts.slice(1), method, owner, acl);
  if (parts[0] === "vault") return handleVault(req, res, d, parts.slice(1), method, owner, acl);
  if (parts[0] === "mailboxes") {
    if (!d.mail) return send(res, 404, { error: "This gateway has no mailboxes." });
    const gone = new AbortController();
    res.on("close", () => gone.abort());
    const body = (method === "POST" || method === "PATCH") && parts.length <= 2 ? await readJson(req) : {};
    // Each person's mailboxes are theirs (#285); someone else's read as none.
    const r = await mailRoute(d.mail, mailboxKey(owner), method, parts.slice(1), body, gone.signal);
    if (r.status === 204) {
      res.writeHead(204).end();
      return;
    }
    return send(res, r.status, r.body);
  }
  if (parts[0] === "bridges") {
    if (!d.bridges) return send(res, 404, { error: "This gateway has no bridges." });
    const gone = new AbortController();
    res.on("close", () => gone.abort());
    const body = ["POST", "PATCH", "PUT"].includes(method) ? await readJson(req) : {};
    const caller = { person: acl.person, ownerId: acl.ownerForNew(), seesBot: (id: string) => acl.bot(id) };
    const r = await bridgeRoute(d.bridges.manager, d.bridges.store, caller, method, parts.slice(1), body, gone.signal);
    if (r.status === 204) {
      res.writeHead(204).end();
      return;
    }
    return send(res, r.status, r.body);
  }
  if (parts[0] === "rooms") {
    const since = cursorFrom(url.searchParams.get("since"), req.headers["last-event-id"]);
    return handleRooms(req, res, d, parts.slice(1), method, since, acl);
  }
  if (parts[0] === "memory") {
    const memory = d.memory;
    if (!memory) return send(res, 404, { error: "Memory isn't available here." });
    const body = method === "PATCH" || method === "PUT" ? await readJson(req) : {};
    const r = memoryRoute(
      memory.store,
      method,
      parts.slice(1),
      body,
      // Turning a bot's memory on or off is a setting of the bot.
      (id) => d.bots.get(id) !== undefined && acl.bot(id, "edit"),
      memory.secrets,
      owner,
    );
    return send(res, r.status, r.body);
  }
  if (parts[0] === "skills") {
    if (!d.skills) return send(res, 404, { error: "Skills aren't available here." });
    const r = skillsRoute(d.skills, method, parts.slice(1), method === "PUT" ? await readJson(req) : {});
    return send(res, r.status, r.body);
  }
  if (parts[0] === "routines" && parts.length === 1 && method === "GET") {
    const routines = d.routines;
    const base = d.webhookBase?.();
    if (!routines) return send(res, 200, []);
    const visible = routines.list().filter((r) => acl.routine(r.id, r.botId));
    return send(
      res,
      200,
      visible.map((r) => ({ ...routines.view(r, base), sharing: acl.sharing("routine", r.id, r.botId) })),
    );
  }
  if (parts[0] !== "bots") return send(res, 404, { error: "Not found" });
  return handleBots(req, res, d, { url, parts, method, acl, who, authorId });
}

/** What a /bots request carries in from the router; `replay` is set while an approved proposal is applied (#399). */
type BotRequest = {
  url: URL;
  parts: string[];
  method: string;
  acl: TeamAccess;
  who: Who;
  authorId: string | undefined;
  replay?: Proposal;
};

/** A body read in advance: an approved proposal's, given to the route a direct edit uses (#399). */
const givenBodies = new WeakMap<IncomingMessage, Record<string, unknown>>();

/** The bot routes, /bots and /bots/:id/…. */
async function handleBots(req: IncomingMessage, res: ServerResponse, d: Deps, r: BotRequest): Promise<void> {
  const { url, parts, method, who, authorId } = r;
  let acl = r.acl;
  const nope = () => send(res, 403, { error: "You don't have permission to change that." });
  // Pinning and hiding a team bot are each person's own (#412): theirs, where they chose, over the bot's.
  const me = acl.person.kind === "person" ? acl.person.id : undefined;
  let prefs = me && d.auth ? d.auth.botPrefs(me) : undefined;
  const withSharing = (bot: Bot) => ({
    ...publicBot(bot),
    ...(bot.team ? prefs?.get(bot.id) : undefined),
    ...(bot.team ? teamBotDetails(d, acl, bot) : {}),
    sharing: acl.sharing("bot", bot.id),
    computerSharing: acl.sharing("computer", bot.id, bot.id),
  });
  if (parts.length === 1 && method === "GET") {
    return send(
      res,
      200,
      d.bots
        .list()
        .filter((b) => acl.bot(b.id))
        .map(withSharing),
    );
  }
  if (parts.length === 1 && method === "POST") {
    const body = await readJson(req);
    if (typeof body.name !== "string") return send(res, 400, { error: "name is required" });
    const avatar = body.avatar === undefined ? undefined : readAvatar(body.avatar);
    if (avatar === null) return send(res, 400, { error: AVATAR_ERROR });
    try {
      const made = d.gateway.createBot({ name: body.name, ...(avatar ? { avatar } : {}) });
      // A new bot is its maker's, private, until they share it.
      d.auth?.setOwnership("bot", made.id, { ownerId: acl.ownerForNew(), visibility: "private" });
      return send(res, 201, withSharing(made));
    } catch (err) {
      if (err instanceof BotRuleError) return send(res, 400, { error: err.message });
      throw err;
    }
  }

  const found = parts[1] ? d.bots.get(parts[1]) : undefined;
  // Someone else's private bot reads the same as no bot, on every route.
  const bot = found && acl.bot(found.id) ? found : undefined;
  if (!bot) return send(res, 404, { error: "Unknown bot" });
  // Team bots (#399): adding one, its proposals, and the gate that turns a member's change into a proposal.
  if (parts[2] === "team" && parts.length === 3 && method === "POST") {
    if (!acl.bot(bot.id, "admin")) return send(res, 403, { error: "Only the bot's owner can add it to the team." });
    return addToTeam(req, res, d, acl, bot, withSharing);
  }
  if (parts[2] === "proposals") return handleProposals(req, res, d, r, bot);
  if (parts[2] === "secrets" && parts.length === 3 && method === "GET") {
    // Names, never values, and only for the bot's owner: the Add to team dialog picks which to keep (#412).
    if (!acl.bot(bot.id, "admin")) return nope();
    return send(res, 200, { names: bot.secretNames ?? [] });
  }
  const sub = parts.slice(2).join("/");
  if (bot.team && !r.replay && parts.length === 2 && method === "PATCH" && me && d.auth) {
    // A person's pin or hide is theirs alone (#412), applied now; the rest goes on as an edit or a proposal.
    const body = await readJson(req);
    const own: BotPrefs = {};
    for (const flag of ["pinned", "hidden"] as const) {
      if (body[flag] === undefined) continue;
      if (typeof body[flag] !== "boolean") return send(res, 400, { error: `${flag} must be true or false` });
      own[flag] = body[flag];
    }
    if (own.hidden && bot.id === d.bots.mainId()) return send(res, 409, { error: "The main bot is always shown." });
    const { pinned: _p, hidden: _h, ...rest } = body;
    if (own.pinned !== undefined || own.hidden !== undefined) {
      d.auth.setBotPrefs(me, bot.id, own);
      prefs = d.auth.botPrefs(me);
    }
    if (!Object.keys(rest).length) return send(res, 200, withSharing(bot));
    givenBodies.set(req, rest);
  }
  if (bot.team && !r.replay && proposable(method, parts.slice(2))) {
    const direct = canEditDirectly(acl.person, bot, d.auth?.teamSettings().membersEditTeamBots === true);
    // A routine they can't see can't be changed or proposed on.
    const routineId = parts[2] === "routines" ? parts[3] : undefined;
    if (routineId && !acl.routine(routineId, bot.id)) return send(res, 404, { error: "Unknown routine" });
    if (!direct) {
      if (!d.proposals || acl.person.kind !== "person") return nope();
      const body = await readJson(req);
      const proposal = d.proposals.add(bot.id, acl.person.id, { method, path: sub, body });
      return send(res, 202, { proposal });
    }
    // The bot's owner, or a member the team lets edit: as an admin of this bot, for this request.
    acl = acl.asTeamBotEditor();
  }
  const since = cursorFrom(url.searchParams.get("since"), req.headers["last-event-id"]);
  // Sharing (#284): PUT /bots/:id/sharing and /bots/:id/computer/sharing {visibility}, by the owner only.
  const sharingOf: OwnedKind | undefined =
    parts[2] === "sharing" && parts.length === 3
      ? "bot"
      : parts[2] === "computer" && parts[3] === "sharing" && parts.length === 4
        ? "computer"
        : undefined;
  if (sharingOf && method === "PUT") {
    const allowed = sharingOf === "bot" ? acl.bot(bot.id, "admin") : acl.computer(bot.id, "admin");
    if (!allowed) return nope();
    return setSharing(req, res, d, acl, sharingOf, bot.id, bot.id);
  }
  const computerRoute = parts[2] === "sandbox" || parts[2] === "screen" || parts[2] === "computer";
  if (computerRoute && !acl.computer(bot.id)) return send(res, 404, { error: "This bot's computer isn't shared." });
  if (parts[2] === "sandbox" && parts.length === 3) {
    // A team bot's computer is the team's (#399): its editors move it; elsewhere only the computer's owner.
    if (method !== "GET" && !acl.computer(bot.id, bot.team ? "edit" : "admin")) return nope();
    return handleBotSandbox(req, res, d, bot.id, method);
  }
  // The screen gateway (#167): view and control capabilities, Take control and Hand back.
  if (parts[2] === "screen" && parts.length === 4 && method === "POST") {
    if (!d.screen) return send(res, 404, { error: "This gateway has no screens." });
    if (parts[3] !== "view" && !acl.computer(bot.id, "edit")) return nope();
    const { gateway, leases } = d.screen;
    const capability = async (kind: "view" | "control") => {
      const gone = new AbortController();
      res.on("close", () => gone.abort());
      const { token, expiresAt, password } = await gateway.session(bot.id, kind, gone.signal);
      const path = `/api/v1/bots/${bot.id}/screen?cap=${token}`;
      return { path, password, expiresAt, control: kind === "control" };
    };
    try {
      if (parts[3] === "view") return send(res, 200, await capability("view"));
      if (parts[3] === "control") {
        leases.takeControl(bot.id);
        return send(res, 200, await capability("control"));
      }
    } catch (err) {
      return send(res, 502, { error: err instanceof Error ? err.message : String(err) });
    }
    if (parts[3] === "handback") {
      leases.handBack(bot.id);
      return send(res, 200, { ok: true });
    }
  }

  if (parts.length === 2 && method === "PATCH") {
    if (!acl.bot(bot.id, "edit")) return nope();
    const body = await readJson(req);
    const patch: BotChange = {};
    for (const flag of ["pinned", "hidden"] as const) {
      if (body[flag] === undefined) continue;
      if (typeof body[flag] !== "boolean") return send(res, 400, { error: `${flag} must be true or false` });
      patch[flag] = body[flag];
    }
    if (typeof body.name === "string" && body.name.trim()) {
      if (Array.from(body.name.trim()).length > MAX_BOT_NAME) {
        return send(res, 400, { error: `Names are at most ${MAX_BOT_NAME} characters.` });
      }
      patch.name = body.name.trim();
    }
    if (body.avatar !== undefined) {
      const avatar = readAvatar(body.avatar);
      if (!avatar) return send(res, 400, { error: AVATAR_ERROR });
      patch.avatar = avatar;
    }
    if (body.main !== undefined) {
      if (body.main !== true) return send(res, 400, { error: "main can only be true" });
      patch.main = true;
    }
    if (typeof body.model === "string") patch.model = body.model.trim() || undefined;
    if (body.roles !== undefined) {
      const roles = body.roles === null ? {} : parseRoles(body.roles);
      if (typeof roles === "string") return send(res, 400, { error: roles });
      patch.roles = Object.keys(roles).length ? roles : undefined;
    }
    if (body.voice !== undefined) {
      const voice = parseBotVoice(body.voice);
      if (typeof voice === "string") return send(res, 400, { error: voice });
      patch.voice = voice && Object.keys(voice).length ? voice : undefined;
    }
    if (body.approvals !== undefined) {
      if (body.approvals !== null && !isApprovalMode(body.approvals)) {
        return send(res, 400, { error: 'approvals must be "ask", "automatic" or null' });
      }
      patch.approvals = body.approvals ?? undefined;
    }
    if (typeof body.baseUrl === "string") {
      if (body.baseUrl && !isHttpUrl(body.baseUrl)) return send(res, 400, { error: "baseUrl must be an http(s) URL" });
      patch.baseUrl = body.baseUrl || undefined;
    }
    if (body.provider !== undefined) {
      if (!isProviderId(body.provider) || !d.providers.has(body.provider)) {
        return send(res, 400, { error: "Unknown provider" });
      }
      patch.provider = body.provider;
    }
    try {
      return send(res, 200, withSharing(d.gateway.updateBot(bot.id, patch)));
    } catch (err) {
      if (err instanceof BotBusyError || err instanceof BotRuleError) return send(res, 409, { error: err.message });
      throw err;
    }
  }

  if (parts.length === 2 && method === "DELETE") {
    if (!acl.bot(bot.id, "admin")) return nope();
    try {
      await d.gateway.deleteBot(bot.id);
      d.auth?.dropOwnership("bot", bot.id);
      d.auth?.dropOwnership("computer", bot.id);
      d.auth?.dropOwnership("library", `${bot.id}/`, true);
      d.proposals?.removeBot(bot.id);
      res.writeHead(204).end();
      return;
    } catch (err) {
      if (err instanceof BotBusyError || err instanceof BotRuleError) return send(res, 409, { error: err.message });
      if (err instanceof BotFilesError) return send(res, 500, { error: err.message });
      throw err;
    }
  }

  if (parts[2] === "tasks") {
    if (!d.tasks) return send(res, 404, { error: "There are no tasks here." });
    const r = await botTasksRoute(d.tasks, bot.id, method, parts.slice(3), () => readJson(req));
    if (!r) return send(res, 404, { error: "Not found" });
    if (r.status === 204) {
      res.writeHead(204).end();
      return;
    }
    return send(res, r.status, r.body);
  }
  if (parts[2] === "routines") return handleRoutines(req, res, d, bot, parts.slice(3), method, acl);
  if (parts[2] === "memory" && parts[3] !== "promote") return teamMemory(req, res, d, r, bot);
  if (parts[2] === "memory" && parts[3] === "promote" && parts.length === 4 && method === "POST") {
    // Whose facts these are: the proposer's when an approved proposal is applied (#400).
    const personId = r.replay?.by ?? (acl.person.kind === "person" ? acl.person.id : undefined);
    return promoteMemories(req, res, d, bot, dataOwner(personId, d.auth?.unrecordedOwnerId()));
  }
  if (parts[2] === "library") {
    if (!d.library) return send(res, 404, { error: "There's no Library here." });
    const itemId = parts[3];
    if (itemId === undefined && method === "GET") {
      return send(
        res,
        200,
        d.library
          .list(bot.id)
          .filter((i) => acl.libraryItem(bot.id, i.id))
          .map((i) => ({ ...i, sharing: acl.sharing("library", `${bot.id}/${i.id}`, bot.id) })),
      );
    }
    if (itemId !== undefined) {
      if (!acl.libraryItem(bot.id, itemId)) return send(res, 404, { error: "There's no such item in this Library." });
      if (parts[4] === "sharing" && parts.length === 5 && method === "PUT") {
        if (!acl.libraryItem(bot.id, itemId, "admin")) return nope();
        return setSharing(req, res, d, acl, "library", `${bot.id}/${itemId}`, bot.id);
      }
      // Reading, sharing a link to it and opening it are for anyone who sees it; changing it is for its editors.
      const reading = method === "GET" || (method === "POST" && parts[4] === "view");
      if (!reading && !acl.libraryItem(bot.id, itemId, "edit")) return nope();
      if (method === "DELETE" && parts.length === 4) d.auth?.dropOwnership("library", `${bot.id}/${itemId}`);
    }
    const r = await botLibraryRoute(
      d.library,
      bot.id,
      method,
      parts.slice(3),
      () => readJson(req),
      d.publicUrl,
      d.views,
      grantedBy(who),
    );
    return r ? sendLibrary(res, r) : send(res, 404, { error: "Not found" });
  }

  switch (`${method} ${parts.slice(2).join("/") || ""}`) {
    case "POST computer/touch":
      // The live view is open: the computer isn't idle (#29).
      d.computers?.used?.(bot.id);
      res.writeHead(204).end();
      return;

    case "GET computer":
      return send(res, 200, await botComputer(d.computers, bot.id));

    case "POST computer/wake": {
      // Waking can take minutes (a first image build): it stops if the app goes away.
      const gone = new AbortController();
      res.on("close", () => gone.abort());
      try {
        return send(res, 200, await botComputer(d.computers, bot.id, gone.signal));
      } catch (err) {
        if (gone.signal.aborted) return;
        return send(res, 502, {
          error: `Couldn't wake the bot's computer: ${err instanceof Error ? err.message : err}`,
        });
      }
    }

    case "GET transcript":
      return send(res, 200, d.store.list(bot.id, since));

    case "GET events":
      return streamLog(res, d, bot.id, since, () => acl.bot(bot.id));

    case "POST messages": {
      const body = await readJson(req);
      if (typeof body.text !== "string" || !body.text.trim()) return send(res, 400, { error: "text is required" });
      const nonce = body.clientNonce;
      if (nonce !== undefined && !(typeof nonce === "string" && nonce.length > 0 && nonce.length <= 100)) {
        return send(res, 400, { error: "clientNonce must be a string of 1 to 100 characters" });
      }
      const threadId = body.threadId;
      if (threadId !== undefined && !(typeof threadId === "string" && threadId.length > 0)) {
        return send(res, 400, { error: "threadId must be a message id" });
      }
      try {
        // The card kinds the client can show; names this gateway doesn't know are dropped.
        const kinds = Array.isArray(body.cardKinds) ? [...new Set(body.cardKinds.filter(isCardKind))] : [];
        const { entry } = await d.gateway.sendMessage(bot.id, body.text, nonce, threadId, kinds, authorId);
        return send(res, 202, { entryId: entry.id });
      } catch (err) {
        if (err instanceof BotBusyError) return send(res, 409, { error: err.message });
        if (err instanceof BotNotFoundError) return send(res, 404, { error: err.message });
        if (err instanceof BotRuleError) return send(res, 400, { error: err.message });
        throw err;
      }
    }

    case "POST fresh":
      try {
        d.gateway.startFresh(bot.id);
        return send(res, 200, { ok: true });
      } catch (err) {
        if (err instanceof BotBusyError) return send(res, 409, { error: err.message });
        throw err;
      }

    case "POST rollback": {
      const body = await readJson(req);
      if (typeof body.entryId !== "string" || !body.entryId) return send(res, 400, { error: "entryId is required" });
      try {
        return send(res, 200, d.gateway.rollBack(bot.id, body.entryId));
      } catch (err) {
        if (err instanceof BotBusyError) return send(res, 409, { error: err.message });
        if (err instanceof BotRuleError) return send(res, 400, { error: err.message });
        throw err;
      }
    }

    case "POST interrupt":
      return d.gateway.interrupt(bot.id)
        ? send(res, 202, { ok: true })
        : send(res, 409, { error: "Nothing is running" });

    default: {
      if (method === "POST" && parts[2] === "entries" && parts[3] && parts.length === 5) {
        const body = await readJson(req);
        try {
          if (parts[4] === "reactions") {
            if (typeof body.emoji !== "string" || typeof body.on !== "boolean") {
              return send(res, 400, { error: "emoji and on are required" });
            }
            return send(res, 200, { reactions: d.gateway.react(bot.id, parts[3], body.emoji, body.on) });
          }
          if (parts[4] === "feedback") {
            const vote = body.vote;
            if (vote !== "up" && vote !== "down" && vote !== null) {
              return send(res, 400, { error: 'vote must be "up", "down" or null' });
            }
            return send(res, 200, { feedback: d.gateway.rate(bot.id, parts[3], vote) });
          }
        } catch (err) {
          if (err instanceof BotRuleError) return send(res, 400, { error: err.message });
          throw err;
        }
      }
      if (method === "POST" && parts[2] === "runs" && parts[3] && parts[4] === "resume" && parts.length === 5) {
        const body = await readJson(req);
        const kinds = Array.isArray(body.cardKinds) ? [...new Set(body.cardKinds.filter(isCardKind))] : [];
        try {
          d.gateway.resumeRun(bot.id, parts[3], kinds);
          return send(res, 202, { ok: true });
        } catch (err) {
          if (err instanceof BotBusyError) return send(res, 409, { error: err.message });
          if (err instanceof BotRuleError) return send(res, 400, { error: err.message });
          throw err;
        }
      }
      const answering = ["cards", "choices", "approvals"].includes(parts[2] ?? "") && parts.length === 4;
      if (method === "POST" && answering && parts[3] && !mayAnswer(d, acl, bot.id, parts[3], bot.id)) {
        return send(res, 403, { error: "This is for the person who asked the bot." });
      }
      if (method === "POST" && parts[2] === "cards" && parts[3] && parts.length === 4) {
        const body = await readJson(req);
        const r = d.gateway.answerCard(bot.id, parts[3], body.answer);
        if (r.result === "invalid") return send(res, 400, { error: r.error });
        if (r.result === "unavailable") return send(res, 503, { error: r.error });
        return r.result === "ok"
          ? send(res, 200, { ok: true })
          : send(res, 404, { error: "No waiting card with that id" });
      }
      if (method === "POST" && parts[2] === "choices" && parts[3] && parts.length === 4) {
        const body = await readJson(req);
        if (typeof body.answer !== "string") return send(res, 400, { error: "answer must be a string" });
        const result = d.gateway.answerChoice(bot.id, parts[3], body.answer);
        if (result === "invalid") return send(res, 400, { error: "That answer isn't one of the choices" });
        return result === "ok"
          ? send(res, 200, { ok: true })
          : send(res, 404, { error: "No pending choice with that id" });
      }
      if (method === "POST" && parts[2] === "approvals" && parts[3] && parts.length === 4) {
        const body = await readJson(req);
        if (typeof body.allow !== "boolean") return send(res, 400, { error: "allow must be true or false" });
        // An empty reason is passed on as is: the gateway shows a plain "Denied" and gives the model a default.
        const reason = typeof body.reason === "string" ? body.reason : "";
        const ok = d.gateway.answerApproval(bot.id, parts[3], body.allow ? { allow: true } : { allow: false, reason });
        return ok ? send(res, 200, { ok: true }) : send(res, 404, { error: "No pending approval with that id" });
      }
      return send(res, 404, { error: "Not found" });
    }
  }
}

/** Whether a bot route changes what a team bot is (#399), so a member's request becomes a proposal. */
function proposable(method: string, sub: readonly string[]): boolean {
  const [area, item] = sub;
  if (sub.length === 0) return method === "PATCH";
  if (area === "sandbox" && sub.length === 1) return method === "PUT";
  if (area === "routines") {
    return (sub.length === 1 && method === "POST") || (sub.length === 2 && (method === "PATCH" || method === "DELETE"));
  }
  return area === "memory" && item === "promote" && sub.length === 2 && method === "POST";
}

/** A team bot's details in the list (#399): when it was last used, and the routines this person sees on it. */
function teamBotDetails(d: Deps, acl: TeamAccess, bot: Bot): Pick<PublicBot, "lastActiveAt" | "routines"> {
  let last = 0;
  for (const e of d.store.list(bot.id)) last = Math.max(last, e.createdAt);
  const routines = (d.routines?.list(bot.id) ?? [])
    .filter((r) => acl.routine(r.id, bot.id))
    .map((r) => ({ id: r.id, name: r.name }));
  return { ...(last ? { lastActiveAt: last } : {}), routines };
}

/**
 * A team bot's team facts (#400), for its owner and the team's owner and admins only (a member is refused):
 * GET /bots/:id/memory?scope=team, DELETE /bots/:id/memory/:factId, POST /bots/:id/memory/demote {factIds}.
 */
async function teamMemory(req: IncomingMessage, res: ServerResponse, d: Deps, r: BotRequest, bot: Bot): Promise<void> {
  const store = d.memory?.store;
  if (!store) return send(res, 404, { error: "Memory isn't available here." });
  if (!bot.team) return send(res, 404, { error: "Only a team bot has team memory." });
  if (!canEditDirectly(r.acl.person, bot, false)) {
    return send(res, 403, { error: "Only the bot's owner or an admin manages its team memory." });
  }
  const [, , , item] = r.parts;
  if (r.parts.length === 3 && r.method === "GET") {
    if (r.url.searchParams.get("scope") !== "team") return send(res, 400, { error: 'scope must be "team"' });
    return send(res, 200, { memories: store.teamFacts(bot.id) });
  }
  if (item === "demote" && r.parts.length === 4 && r.method === "POST") {
    const ids = (await readJson(req)).factIds;
    if (!Array.isArray(ids) || !ids.length || !ids.every((id): id is string => typeof id === "string")) {
      return send(res, 400, { error: "factIds must be a list of memory ids" });
    }
    try {
      return send(res, 200, { memories: store.demote(bot.id, ids) });
    } catch (err) {
      if (err instanceof MemoryError) return send(res, 404, { error: err.message });
      throw err;
    }
  }
  if (item && r.parts.length === 4 && r.method === "DELETE") {
    const m = store.get(item);
    if (!m || m.botId !== bot.id || m.scope !== "team") return send(res, 404, { error: "That memory doesn't exist." });
    store.remove(item);
    res.writeHead(204).end();
    return;
  }
  return send(res, 404, { error: "Not found" });
}

/** POST /bots/:id/memory/promote {factIds} (#400): `owner`'s facts with a team bot become the team's. */
async function promoteMemories(
  req: IncomingMessage,
  res: ServerResponse,
  d: Deps,
  bot: Bot,
  owner: DataOwner,
): Promise<void> {
  const store = d.memory?.store;
  if (!store) return send(res, 404, { error: "Memory isn't available here." });
  if (!bot.team) return send(res, 400, { error: "Only a team bot has team memory." });
  const body = await readJson(req);
  const ids = body.factIds;
  if (!Array.isArray(ids) || !ids.length || !ids.every((id): id is string => typeof id === "string")) {
    return send(res, 400, { error: "factIds must be a list of memory ids" });
  }
  // Someone else's memory reads as no memory (#285).
  const mine = (id: string) => {
    const m = store.get(id);
    return m !== undefined && m.botId === bot.id && owns(owner, m.personId);
  };
  if (!ids.every(mine)) return send(res, 404, { error: "That memory doesn't exist." });
  try {
    return send(res, 200, { memories: store.promote(bot.id, ids) });
  } catch (err) {
    if (err instanceof MemoryError) return send(res, 400, { error: err.message });
    throw err;
  }
}

/**
 * POST /bots/:id/team {keepSecrets} (#399): true keeps every secret, false none, a list of names keeps those (#412).
 * The caller has checked that this person owns the bot.
 */
async function addToTeam(
  req: IncomingMessage,
  res: ServerResponse,
  d: Deps,
  acl: TeamAccess,
  bot: Bot,
  view: (bot: Bot) => unknown,
): Promise<void> {
  const body = await readJson(req);
  const keep = body.keepSecrets;
  const names = Array.isArray(keep) && keep.every((n): n is string => typeof n === "string") ? keep : undefined;
  if (typeof keep !== "boolean" && !names) {
    return send(res, 400, { error: "keepSecrets must be true, false or a list of secret names" });
  }
  const ownerId = acl.sharing("bot", bot.id).ownerId;
  try {
    const next = d.gateway.makeTeamBot(bot.id, ownerId ?? undefined, names ?? keep === true);
    // Everyone uses it and its computer; its owner keeps deciding who changes it.
    d.auth?.setOwnership("bot", bot.id, { ownerId, visibility: "team" });
    d.auth?.setOwnership("computer", bot.id, { ownerId, visibility: "team" });
    return send(res, 200, view(next));
  } catch (err) {
    if (err instanceof BotBusyError) return send(res, 409, { error: err.message });
    if (err instanceof SecretStoreUnavailableError) return send(res, 503, { error: err.message });
    throw err;
  }
}

/** GET /bots/:id/proposals and POST /bots/:id/proposals/:pid {decision} (#399). */
async function handleProposals(
  req: IncomingMessage,
  res: ServerResponse,
  d: Deps,
  r: BotRequest,
  bot: Bot,
): Promise<void> {
  const { parts, method, acl } = r;
  const store = d.proposals;
  if (!store) return send(res, 404, { error: "There are no proposals here." });
  // The bot's owner and the team's owner and admins decide; a member sees their own.
  const decides = canEditDirectly(acl.person, bot, false);
  const person = acl.person;
  if (parts.length === 3 && method === "GET") {
    return send(
      res,
      200,
      store.list(bot.id).filter((p) => decides || (person.kind === "person" && p.by === person.id)),
    );
  }
  const pid = parts[3];
  if (parts.length !== 4 || method !== "POST" || !pid) return send(res, 404, { error: "Not found" });
  const proposal = store.get(pid);
  if (!proposal || proposal.botId !== bot.id) return send(res, 404, { error: "There's no such proposal." });
  if (!decides) return send(res, 403, { error: "Only the bot's owner or an admin can decide." });
  const body = await readJson(req);
  if (body.decision !== "approve" && body.decision !== "reject") {
    return send(res, 400, { error: 'decision must be "approve" or "reject"' });
  }
  const by = acl.ownerForNew() ?? "local";
  // Marked first, so two approvals at once can't both apply it.
  const decided = store.decide(pid, body.decision === "approve" ? "approved" : "rejected", by);
  if (!decided) return send(res, 409, { error: "That proposal was already decided." });
  if (decided.status === "rejected") {
    d.onProposalDecided?.(decided);
    return send(res, 200, { proposal: decided });
  }
  // Applied through the route a direct edit uses, as an editor of this bot; anything new is the proposer's.
  givenBodies.set(req, proposal.change.body);
  const path = proposal.change.path ? proposal.change.path.split("/") : [];
  try {
    await handleBots(req, res, d, {
      ...r,
      parts: ["bots", bot.id, ...path],
      method: proposal.change.method,
      acl: acl.asTeamBotEditor(proposal.by),
      replay: decided,
    });
  } catch (err) {
    store.reopen(pid);
    throw err;
  }
  // It no longer fits (the routine is gone, a name is taken): it waits, and the answer says why.
  if (res.statusCode >= 400) store.reopen(pid);
  else d.onProposalDecided?.(decided);
}

/**
 * Whether this person may answer a card, choice or approval in a run (#285): the person who started the run; on a
 * shared bot, also the team's owner and admins. Local mode and runs nobody on a team started: anyone who sees it.
 */
function mayAnswer(d: Deps, acl: TeamAccess, logId: string, entryId: string, botId: string): boolean {
  const p = acl.person;
  if (p.kind === "local") return true;
  const runId = d.store.get(logId, entryId)?.runId;
  const starter = runId ? d.gateway.runStarter(runId) : undefined;
  if (starter === undefined || starter === p.id) return true;
  return (p.role === "owner" || p.role === "admin") && botId !== "" && acl.sharing("bot", botId).visibility === "team";
}

/** The people in a group chat (#285): its owner, and everyone when it's shared with the team. Empty in local mode. */
function roomMembers(d: Deps, acl: TeamAccess, roomId: string): { id: string; name: string }[] {
  if (!d.auth) return [];
  const sharing = acl.sharing("room", roomId);
  return d.auth
    .people()
    .filter((p) => sharing.visibility === "team" || p.id === sharing.ownerId)
    .map((p) => ({ id: p.id, name: p.name }));
}

/** Routes that change the whole gateway's settings, for the team's owner and admins only (#284). */
function isGatewaySetting(parts: string[], path: string, method: string): boolean {
  if (method === "GET" || method === "HEAD") return false;
  if (path === "/models/roles" || path === "/computer/settings" || path === "/gateway/settings") return true;
  if (parts[0] === "voice") return parts[1] === "settings";
  return ["providers", "sandboxes", "push", "integrations", "skills"].includes(parts[0] ?? "");
}

/** PUT …/sharing {visibility}: the caller has checked that this person owns it. Keeps the owner it has. */
async function setSharing(
  req: IncomingMessage,
  res: ServerResponse,
  d: Deps,
  acl: TeamAccess,
  kind: OwnedKind,
  id: string,
  botId?: string,
): Promise<void> {
  if (!d.auth) return send(res, 404, { error: "Sharing needs accounts on this gateway." });
  const body = await readJson(req);
  const visibility = VISIBILITIES.find((v) => v === body.visibility);
  if (!visibility) return send(res, 400, { error: 'visibility must be "private" or "team"' });
  const sharing = { ownerId: acl.sharing(kind, id, botId).ownerId, visibility };
  d.auth.setOwnership(kind, id, sharing);
  return send(res, 200, sharing);
}

/** A chat's entries as Server-Sent Events: a bot's, or a room's (#37). */
function streamLog(res: ServerResponse, d: Deps, logId: string, since: number, allowed: () => boolean): void {
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
  // retry: how soon a browser EventSource reconnects. Then something at once, so the client knows it's live.
  res.write("retry: 2000\n: connected\n\n");
  // id = updatedSeq: EventSource sends it back as Last-Event-ID, so a plain browser client resumes by itself.
  // Access is checked before every entry (#284): when the chat stops being shared with this person, it ends.
  const write = (e: TranscriptEntry) => {
    if (!allowed()) {
      res.end();
      return;
    }
    res.write(`id: ${e.updatedSeq}\ndata: ${JSON.stringify(e)}\n\n`);
  };
  // Backlog and live entries in updatedSeq order, set up in the same tick so nothing falls in between.
  for (const e of d.store.changedSince(logId, since)) write(e);
  // A deleted chat's stream ends, so the client stops showing a chat that no longer exists.
  const unsubscribe = d.store.subscribe(logId, write, () => res.end());
  const heartbeat = setInterval(() => (allowed() ? res.write(": ping\n\n") : res.end()), d.heartbeatMs ?? HEARTBEAT_MS);
  // `res` closes when the client disconnects (req "close" can fire once the request body is read).
  res.on("close", () => {
    unsubscribe();
    clearInterval(heartbeat);
  });
}

/** Group chats' routes (#37): `rest` is what follows /rooms. */
async function handleRooms(
  req: IncomingMessage,
  res: ServerResponse,
  d: Deps,
  rest: string[],
  method: string,
  since: number,
  acl: TeamAccess,
): Promise<void> {
  const g = d.gateway;
  const withSharing = (r: PublicRoom) => ({
    ...r,
    sharing: acl.sharing("room", r.id),
    members: roomMembers(d, acl, r.id),
  });
  // A person puts in a group chat only bots they can see.
  const hiddenBot = (botIds: readonly string[] | undefined) => botIds?.find((b) => !acl.bot(b));
  try {
    if (rest.length === 0 && method === "GET") {
      return send(
        res,
        200,
        g
          .listRooms()
          .filter((r) => acl.room(r.id))
          .map(withSharing),
      );
    }
    if (rest.length === 0 && method === "POST") {
      const body = await readJson(req);
      const room = readRoom(body, true);
      if (typeof room === "string") return send(res, 400, { error: room });
      if (hiddenBot(room.botIds)) return send(res, 400, { error: "There's no such bot." });
      const made = g.createRoom({ name: room.name ?? "", botIds: room.botIds ?? [], ...room });
      d.auth?.setOwnership("room", made.id, { ownerId: acl.ownerForNew(), visibility: "private" });
      return send(res, 201, withSharing(made));
    }
    const id = rest[0];
    const room = id && acl.room(id) ? g.listRooms().find((r) => r.id === id) : undefined;
    if (!id || !room) return send(res, 404, { error: "No such group chat" });
    const logId = roomLog(id);
    const route = `${method} ${rest.slice(1).join("/")}`;
    if (route === "PUT sharing") {
      if (!acl.room(id, "admin")) return send(res, 403, { error: "Only the group chat's owner can share it." });
      return setSharing(req, res, d, acl, "room", id);
    }
    if ((route === "PATCH " && !acl.room(id, "edit")) || (route === "DELETE " && !acl.room(id, "admin"))) {
      return send(res, 403, { error: "You don't have permission to change that." });
    }
    if (route === "DELETE ") d.auth?.dropOwnership("room", id);
    if (route === "PATCH ") {
      const change = readRoom(await readJson(req), false);
      if (typeof change !== "string" && hiddenBot(change.botIds)) {
        return send(res, 400, { error: "There's no such bot." });
      }
      if (typeof change === "string") return send(res, 400, { error: change });
      return send(res, 200, g.updateRoom(id, change));
    }
    if (route === "DELETE ") {
      g.deleteRoom(id);
      res.writeHead(204).end();
      return;
    }
    if (route === "GET transcript") return send(res, 200, d.store.list(logId, since));
    if (route === "GET events") return streamLog(res, d, logId, since, () => acl.room(id));
    if (route === "POST messages") {
      const body = await readJson(req);
      if (typeof body.text !== "string" || !body.text.trim()) return send(res, 400, { error: "text is required" });
      const nonce = body.clientNonce;
      if (nonce !== undefined && !(typeof nonce === "string" && nonce.length > 0 && nonce.length <= 100)) {
        return send(res, 400, { error: "clientNonce must be a string of 1 to 100 characters" });
      }
      const kinds = Array.isArray(body.cardKinds) ? [...new Set(body.cardKinds.filter(isCardKind))] : [];
      const { entry } = g.sendRoomMessage(id, body.text, nonce, kinds, acl.ownerForNew() ?? undefined);
      return send(res, 202, { entryId: entry.id });
    }
    if (route === "POST interrupt") {
      return g.interruptRoom(id) ? send(res, 202, { ok: true }) : send(res, 409, { error: "Nothing is running" });
    }
    if (route === "GET members") return send(res, 200, roomMembers(d, acl, id));
    const entryId = rest[2];
    if (method === "POST" && rest.length === 3 && entryId) {
      const speaker = d.store.get(logId, entryId)?.speaker ?? "";
      if (!mayAnswer(d, acl, logId, entryId, speaker)) {
        return send(res, 403, { error: "This is for the person who asked the bot." });
      }
      const body = await readJson(req);
      if (rest[1] === "approvals") {
        if (typeof body.allow !== "boolean") return send(res, 400, { error: "allow must be true or false" });
        const reason = typeof body.reason === "string" ? body.reason : "";
        const ok = g.answerApproval(logId, entryId, body.allow ? { allow: true } : { allow: false, reason });
        return ok ? send(res, 200, { ok: true }) : send(res, 404, { error: "No pending approval with that id" });
      }
      if (rest[1] === "choices") {
        if (typeof body.answer !== "string") return send(res, 400, { error: "answer must be a string" });
        const result = g.answerChoice(logId, entryId, body.answer);
        if (result === "invalid") return send(res, 400, { error: "That answer isn't one of the choices" });
        return result === "ok"
          ? send(res, 200, { ok: true })
          : send(res, 404, { error: "No pending choice with that id" });
      }
      if (rest[1] === "cards") {
        const r = g.answerCard(logId, entryId, body.answer);
        if (r.result === "invalid") return send(res, 400, { error: r.error });
        if (r.result === "unavailable") return send(res, 503, { error: r.error });
        return r.result === "ok"
          ? send(res, 200, { ok: true })
          : send(res, 404, { error: "No waiting card with that id" });
      }
    }
  } catch (err) {
    if (err instanceof RoomError) return send(res, 400, { error: err.message });
    if (err instanceof BotBusyError) return send(res, 409, { error: err.message });
    throw err;
  }
  return send(res, 404, { error: "Not found" });
}

/** A room's fields from a request body, or what's wrong with them; the gateway checks the values. */
function readRoom(body: Record<string, unknown>, isNew: boolean): RoomChange | string {
  const { name, botIds, leadId } = body;
  if (isNew ? typeof name !== "string" : name !== undefined && typeof name !== "string") return "name must be a string";
  if (isNew ? !Array.isArray(botIds) : botIds !== undefined && !Array.isArray(botIds)) return "botIds must be a list";
  if (Array.isArray(botIds) && (botIds.length > 50 || !botIds.every((b) => typeof b === "string"))) {
    return "botIds must be a list of bot ids";
  }
  if (leadId !== undefined && typeof leadId !== "string") return "leadId must be a string";
  return {
    ...(typeof name === "string" ? { name } : {}),
    ...(Array.isArray(botIds) ? { botIds: botIds as string[] } : {}),
    ...(typeof leadId === "string" ? { leadId } : {}),
  };
}

/** The cloud vendors' keys, and which sandboxes this gateway has (#170). Keys are never sent back. */
async function handleSandboxes(
  req: IncomingMessage,
  res: ServerResponse,
  d: Deps,
  parts: string[],
  method: string,
): Promise<void> {
  const reg = d.sandboxes;
  if (!reg) return send(res, 404, { error: "There are no sandboxes here." });
  if (parts.length === 1 && method === "GET")
    return send(res, 200, { default: reg.defaultId, providers: reg.options() });
  if (parts.length !== 3 || parts[2] !== "key" || (method !== "PUT" && method !== "DELETE")) {
    return send(res, 404, { error: "Not found" });
  }
  const vendor = parts[1];
  if (!isSandboxVendor(vendor)) return send(res, 400, { error: "This sandbox doesn't use an API key" });
  try {
    if (method === "DELETE") reg.removeKey(vendor);
    else {
      const body = await readJson(req);
      const key = typeof body.key === "string" ? body.key.trim() : "";
      if (!key) return send(res, 400, { error: "key is required" });
      reg.setKey(vendor, key);
    }
  } catch (err) {
    if (err instanceof SecretStoreUnavailableError) return send(res, 503, { error: err.message });
    throw err;
  }
  res.writeHead(204).end();
}

/** A bot's sandbox provider; choosing another moves its files there (#170). */
async function handleBotSandbox(
  req: IncomingMessage,
  res: ServerResponse,
  d: Deps,
  botId: string,
  method: string,
): Promise<void> {
  const reg = d.sandboxes;
  if (!reg) return send(res, 404, { error: "There are no sandboxes here." });
  if (method === "GET") return send(res, 200, { provider: reg.choiceOf(botId) });
  if (method !== "PUT") return send(res, 404, { error: "Not found" });
  const body = await readJson(req);
  if (typeof body.provider !== "string") return send(res, 400, { error: "provider is required" });
  if (d.gateway.isRunning(botId)) return send(res, 409, { error: "Wait for the bot to finish before moving it." });
  // The move can take minutes (an export and an import); it stops when the client goes away.
  const gone = new AbortController();
  res.on("close", () => gone.abort());
  const signal = AbortSignal.any([gone.signal, AbortSignal.timeout(30 * 60_000)]);
  try {
    return send(res, 200, { provider: await reg.choose(botId, body.provider, signal) });
  } catch (err) {
    if (err instanceof SandboxChoiceError) return send(res, 400, { error: err.message });
    if (err instanceof SandboxBusyError) return send(res, 409, { error: err.message });
    if (err instanceof SecretStoreUnavailableError) return send(res, 503, { error: err.message });
    console.error(`Couldn't move ${botId}'s computer to ${body.provider}:`, err);
    if (res.destroyed) return;
    const why = err instanceof Error ? err.message : String(err);
    return send(res, 502, { error: `Couldn't move the bot's computer; it stays where it was. ${why}` });
  }
}

async function handleProviders(
  req: IncomingMessage,
  res: ServerResponse,
  parts: string[],
  method: string,
  d: Deps,
): Promise<void> {
  if (parts.length === 1 && method === "GET") {
    const list = [...d.providers.values()].map(
      (p): ProviderSummary => ({
        id: p.id,
        ...(p.info?.() ?? { label: p.id, local: false, configured: true }),
        needsKey: needsKey(p.id),
        keySource: d.credentials.source(p.id) ?? null,
      }),
    );
    return send(res, 200, list);
  }
  const provider = isProviderId(parts[1]) ? d.providers.get(parts[1]) : undefined;
  if (!provider || parts.length !== 3) return send(res, 404, { error: "Not found" });
  const action = `${method} ${parts[2]}`;

  if (action === "PUT key" || action === "DELETE key") {
    if (!acceptsKey(provider.id)) return send(res, 400, { error: "This provider doesn't use an API key" });
    try {
      d.modelLists.forget(provider.id);
      if (method === "DELETE") d.credentials.delete(provider.id);
      else {
        const body = await readJson(req);
        const key = typeof body.key === "string" ? body.key.trim() : "";
        if (!key) return send(res, 400, { error: "key is required" });
        d.credentials.set(provider.id, key);
      }
    } catch (err) {
      if (err instanceof KeyStoreUnavailableError) return send(res, 503, { error: err.message });
      throw err;
    }
    res.writeHead(204).end();
    return;
  }

  if (action === "GET models" || action === "POST test") {
    if (!provider.listModels) return send(res, 404, { error: "This provider doesn't list its models" });
    let baseUrl: string | undefined;
    let cached = false; // the picker opening takes a recent list; a test or Refresh asks the provider
    if (method === "POST") {
      const body = await readJson(req);
      cached = body.cached === true;
      if (typeof body.baseUrl === "string" && body.baseUrl) {
        if (!isHttpUrl(body.baseUrl)) return send(res, 400, { error: "baseUrl must be an http(s) URL" });
        baseUrl = body.baseUrl;
      }
    }
    try {
      const models = await d.modelLists.get(provider.id, { ...(baseUrl ? { baseUrl } : {}), cached });
      return send(res, 200, method === "POST" ? { ok: true, models } : { models });
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      // A failed test is an answer, not a gateway error: the UI shows the message next to the key field.
      if (method === "POST") return send(res, 200, { ok: false, error });
      // Missing key or model is a settings problem (409), not an unreachable server (502).
      return send(res, err instanceof NotConfiguredError ? 409 : 502, { error });
    }
  }
  return send(res, 404, { error: "Not found" });
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Only this machine's own clients may call the gateway: it can run commands and holds API keys.
 * - Host must be a loopback name, which defeats DNS rebinding (evil.example resolving to 127.0.0.1).
 * - A browser Origin, when sent, must be loopback or explicitly allowed, so a web page can't drive the API.
 * - Requests that change things must be JSON, which browsers can't send cross-site without a CORS preflight.
 * Returns the reason to refuse, or undefined to allow.
 */
export function refuseForeignRequest(
  req: IncomingMessage,
  allowedOrigins: string[],
  allowedHosts: string[] = [],
): string | undefined {
  const host = hostHeader(req);
  if (!LOOPBACK.has(host) && !allowedHosts.includes(host)) return "Requests must be addressed to localhost";
  const origin = req.headers.origin;
  if (origin && !allowedOrigins.includes(origin)) {
    let hostname = "";
    try {
      const u = new URL(origin);
      if (u.protocol === "http:" || u.protocol === "https:") hostname = u.hostname.toLowerCase();
    } catch {
      // "null" and other opaque origins aren't URLs: refused below
    }
    if (!LOOPBACK.has(hostname)) return "This origin may not call the gateway";
  }
  const method = req.method ?? "GET";
  const hasBody = Number(req.headers["content-length"] ?? 0) > 0 || req.headers["transfer-encoding"] !== undefined;
  const type = req.headers["content-type"] ?? "";
  // An upload's bytes (#30): a web page can't send this type without asking first, and the origin check holds.
  const fileUpload =
    method === "PUT" &&
    /^\/local\/files\//.test(apiPath(new URL(req.url ?? "/", "http://localhost").pathname)) &&
    type === "application/octet-stream";
  // Recorded speech (#36): like an upload, audio/* isn't a type a web page can send without asking first.
  const route = apiPath(new URL(req.url ?? "/", "http://localhost").pathname);
  const audioUpload =
    method === "POST" &&
    /^audio\//.test(type) &&
    (route === "/voice/transcribe" || /^\/bots\/[^/]+\/voice$/.test(route));
  if (MUTATING.has(method) && hasBody && !type.startsWith("application/json") && !fileUpload && !audioUpload) {
    return "Send JSON (content-type: application/json)";
  }
  return undefined;
}

function isHttpUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

/** SSE: a snapshot of every bot's activity now, then a fresh one whenever a run starts or ends. */
function streamActivity(res: ServerResponse, d: HttpDeps, acl: TeamAccess): void {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  res.write("retry: 2000\n: connected\n\n");
  // Only the bots this person sees, checked on every snapshot (#284).
  const seen = (b: BotActivity): BotActivity => {
    if (!b.room || acl.room(b.room)) return b;
    const { room: _hidden, ...rest } = b;
    return rest;
  };
  const write = (bots: BotActivity[]) =>
    res.write(`data: ${JSON.stringify(bots.filter((b) => acl.bot(b.botId)).map(seen))}\n\n`);
  write(d.gateway.activity());
  const unsubscribe = d.gateway.subscribeActivity(write);
  const heartbeat = setInterval(() => res.write(": ping\n\n"), d.heartbeatMs ?? HEARTBEAT_MS);
  res.on("close", () => {
    unsubscribe();
    clearInterval(heartbeat);
  });
}

const AVATAR_ERROR = "avatar must be {shape, color} with a known shape and color";

/** A posted avatar, checked; null when it isn't one. */
function readAvatar(v: unknown): { shape: AvatarShape; color: AvatarColor } | null {
  if (typeof v !== "object" || v === null) return null;
  const { shape, color } = v as { shape?: unknown; color?: unknown };
  return isAvatarShape(shape) && isAvatarColor(color) ? { shape, color } : null;
}

function publicBot(bot: Bot): PublicBot {
  const { sessionId: _s, sessionProvider: _p, sessionAt: _a, threadSessions: _t, secretNames, ...rest } = bot;
  // How many, never which (#308): the share switch warns that sharing a bot shares its secrets.
  return secretNames?.length ? { ...rest, secretCount: secretNames.length } : rest;
}

const SESSION_COOKIE = "sp_session";

/** Where the phone app's pages live (issue 176): Capacitor's own origins on iOS and Android. */
export const APP_ORIGINS: readonly string[] = ["capacitor://localhost", "https://localhost"];

/**
 * A request from the phone app: "none" when it isn't one; a CORS preflight; "refused" when it carries a cookie
 * (the app never has one, so it's someone else's); else "app", which decideAccess then checks as usual.
 */
export function appOriginCheck(req: IncomingMessage): "none" | "preflight" | "refused" | "app" {
  const origin = req.headers.origin;
  if (!origin || !APP_ORIGINS.includes(origin)) return "none";
  if (req.method === "OPTIONS") return "preflight";
  return req.headers.cookie ? "refused" : "app";
}

function answerPreflight(req: IncomingMessage, res: ServerResponse): void {
  res.writeHead(204, {
    "access-control-allow-origin": req.headers.origin ?? "",
    "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE",
    "access-control-allow-headers": "authorization, content-type, x-smartyprompts, last-event-id",
    "access-control-max-age": "600",
    vary: "Origin",
  });
  res.end();
}

/** The same request without its Origin, for the checks that don't apply to the phone app's own origin. */
function withoutOrigin(req: IncomingMessage): IncomingMessage {
  const { origin: _origin, ...headers } = req.headers;
  return { headers, method: req.method, url: req.url } as unknown as IncomingMessage;
}

function sameSecret(given: string, want: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}

function bearerOf(req: IncomingMessage): string | undefined {
  const header = req.headers.authorization;
  return header?.startsWith("Bearer ") ? header.slice(7) : undefined;
}

function cookieOf(req: IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim() || undefined;
  }
  return undefined;
}

function hostHeader(req: IncomingMessage): string {
  return (req.headers.host ?? "").replace(/:\d+$/, "").toLowerCase();
}

function hostOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  return new URL(url).hostname.toLowerCase();
}

const LOOPBACK_ADDRESS = /^(127\.|::1$|::ffff:127\.)/;

/** Sent from this computer and addressed to it, so no other machine is in the way. */
function fromLoopback(req: IncomingMessage): boolean {
  return LOOPBACK.has(hostHeader(req)) && LOOPBACK_ADDRESS.test(req.socket.remoteAddress ?? "");
}

function sessionCookie(req: IncomingMessage, token: string, maxAgeSeconds: number): string {
  // Secure everywhere but plain loopback: beyond it the gateway sits behind HTTPS (FR-GW-2).
  const secure = LOOPBACK.has(hostHeader(req)) ? "" : "; Secure";
  return `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}${secure}`;
}

function sendWithCookie(res: ServerResponse, status: number, body: unknown, cookie: string): void {
  res.writeHead(status, { "content-type": "application/json", "set-cookie": cookie });
  res.end(JSON.stringify(body));
}

const isDevicePlatform = (v: unknown): v is DevicePlatform =>
  typeof v === "string" && (DEVICE_PLATFORMS as readonly string[]).includes(v);

/** Accounts, devices and pairing (#160). */
async function handleAuth(
  req: IncomingMessage,
  res: ServerResponse,
  d: Deps,
  who: Who,
  parts: string[],
  method: string,
): Promise<void> {
  const auth = d.auth;
  if (!auth) return send(res, 404, { error: "Accounts aren't set up on this gateway." });
  const path = `/${parts.join("/")}`;
  // Anonymous reaches a route that isn't public only on today's open loopback gateway, which is trusted.
  const trusted = who.kind !== "anonymous" || !isPublicRoute(method, path);
  const session = who.kind === "session" ? who.session : undefined;
  try {
    if (method === "POST" && path === "/auth/setup") {
      if (!fromLoopback(req)) return send(res, 403, { error: "Make the account on the gateway's own computer." });
      if (auth.hasAccount()) return send(res, 409, { error: "This gateway already has its account." });
      const body = await readJson(req);
      const name = typeof body.name === "string" ? body.name : "";
      const password = typeof body.password === "string" ? body.password : "";
      const problem = passwordProblem(password);
      if (problem) return send(res, 400, { error: problem });
      const account = auth.createAccount(name, await hashPassword(password));
      const { token } = auth.startCookieSession(account.id);
      return sendWithCookie(res, 201, { account }, sessionCookie(req, token, COOKIE_SESSION_MS / 1000));
    }
    if (method === "POST" && path === "/auth/sign-in") {
      const body = await readJson(req);
      const name = typeof body.name === "string" ? body.name.trim().toLowerCase() : "";
      const password = typeof body.password === "string" ? body.password : "";
      const keys = [`name:${name}`, `addr:${req.socket.remoteAddress ?? ""}`];
      const wait = d.limiter.waitFor(keys);
      if (wait > 0) {
        return send(res, 429, { error: `Too many tries. Wait ${Math.ceil(wait / 1000)} seconds and try again.` });
      }
      const account = auth.accountByName(name);
      // A wrong name costs as much as a wrong password, so timing doesn't tell which names exist.
      const ok = account ? await verifyPassword(password, account.passwordHash) : (await hashPassword(password), false);
      if (!account || !ok) {
        d.limiter.failed(keys);
        return send(res, 401, { error: "That name and password don't match." });
      }
      d.limiter.succeeded(keys);
      const pub = { id: account.id, name: account.name, createdAt: account.createdAt, role: account.role };
      const device = body.device as { label?: unknown; platform?: unknown } | undefined;
      if (device !== undefined) {
        if (typeof device !== "object" || device === null || typeof device.label !== "string") {
          return send(res, 400, { error: "device must be {label, platform}" });
        }
        if (!isDevicePlatform(device.platform)) return send(res, 400, { error: "Unknown device platform" });
        const made = auth.addDevice(account.id, device.label, device.platform);
        return send(res, 200, { account: pub, deviceId: made.deviceId, token: made.token });
      }
      const { token } = auth.startCookieSession(account.id);
      return sendWithCookie(res, 200, { account: pub }, sessionCookie(req, token, COOKIE_SESSION_MS / 1000));
    }
    if (method === "POST" && path === "/pairing/redeem") {
      const body = await readJson(req);
      if (typeof body.code !== "string" || typeof body.label !== "string") {
        return send(res, 400, { error: "Send {code, label, platform}" });
      }
      if (!isDevicePlatform(body.platform)) return send(res, 400, { error: "Unknown device platform" });
      const keys = [`pair:${req.socket.remoteAddress ?? ""}`];
      const wait = d.limiter.waitFor(keys);
      if (wait > 0) {
        return send(res, 429, { error: `Too many tries. Wait ${Math.ceil(wait / 1000)} seconds and try again.` });
      }
      try {
        const made = auth.redeemPairingCode(body.code, body.label, body.platform);
        d.limiter.succeeded(keys);
        return send(res, 200, { deviceId: made.deviceId, token: made.token });
      } catch (err) {
        if (err instanceof AuthError) d.limiter.failed(keys);
        throw err;
      }
    }
    if (method === "POST" && (path === "/auth/join" || path === "/auth/invite")) {
      // Invite links (#283): checking one and spending one share a rate limit, so tokens can't be guessed at.
      const body = await readJson(req);
      const token = typeof body.token === "string" ? body.token : "";
      const keys = [`invite:${req.socket.remoteAddress ?? ""}`];
      const wait = d.limiter.waitFor(keys);
      if (wait > 0) {
        return send(res, 429, { error: `Too many tries. Wait ${Math.ceil(wait / 1000)} seconds and try again.` });
      }
      if (path === "/auth/invite") {
        const open = token !== "" && auth.inviteOpen(token);
        if (!open) d.limiter.failed(keys);
        return send(res, 200, { open });
      }
      const name = typeof body.name === "string" ? body.name : "";
      const password = typeof body.password === "string" ? body.password : "";
      const problem = passwordProblem(password);
      if (problem) return send(res, 400, { error: problem });
      const device = body.device as { label?: unknown; platform?: unknown } | undefined;
      if (device !== undefined) {
        if (typeof device !== "object" || device === null || typeof device.label !== "string") {
          return send(res, 400, { error: "device must be {label, platform}" });
        }
        if (!isDevicePlatform(device.platform)) return send(res, 400, { error: "Unknown device platform" });
      }
      let account: Account;
      try {
        account = auth.joinWithInvite(token, name, await hashPassword(password));
      } catch (err) {
        if (err instanceof AuthError && err.status === 400 && !auth.inviteOpen(token)) d.limiter.failed(keys);
        throw err;
      }
      d.limiter.succeeded(keys);
      if (device && typeof device.label === "string" && isDevicePlatform(device.platform)) {
        const made = auth.addDevice(account.id, device.label, device.platform);
        return send(res, 201, { account, deviceId: made.deviceId, token: made.token });
      }
      const { token: cookieToken } = auth.startCookieSession(account.id);
      return sendWithCookie(res, 201, { account }, sessionCookie(req, cookieToken, COOKIE_SESSION_MS / 1000));
    }
    if (!trusted) return send(res, 401, { error: "Unauthorized" });
    const person = personOf(who, (id) => auth.account(id)?.role);
    if (!person) return send(res, 401, { error: "Unauthorized" });
    // A person sees and removes only their own devices; local mode sees them all, as before.
    const mine = person.kind === "person" ? person.id : undefined;

    if (parts[0] === "team") {
      // Name, settings, invites and ownership (#398).
      const gone = new AbortController();
      res.on("close", () => gone.abort());
      const teamBody = method === "PUT" || method === "POST" ? await readJson(req) : {};
      const gateway = d.publicUrl ?? `http://${req.headers.host ?? "127.0.0.1"}`;
      const reply = await teamRoute(
        { auth, person, gateway, mail: d.mail, signal: gone.signal },
        method,
        parts,
        teamBody,
      );
      if (reply) return send(res, reply.status, reply.body);
      if (method === "DELETE" && parts[1] === "people" && parts[2] && parts.length === 3) {
        if (!canManageTeam(person)) return send(res, 403, { error: "Only owners and admins can remove people." });
        const target = auth.account(parts[2]);
        if (!target) return send(res, 404, { error: "No such person." });
        if (target.role === "admin" && !canChangeRoles(person)) {
          return send(res, 403, { error: "Only the owner can remove an admin." });
        }
        const ended = auth.removePerson(parts[2]);
        d.open.end(ended, res);
        return send(res, 204, undefined);
      }
      if (method === "PUT" && parts[1] === "people" && parts[2] && parts[3] === "role" && parts.length === 4) {
        if (!canChangeRoles(person)) return send(res, 403, { error: "Only the owner can change roles." });
        const role = ROLES.find((r) => r === teamBody.role);
        if (!role) return send(res, 400, { error: "role must be admin or member" });
        return send(res, 200, auth.setRole(parts[2], role));
      }
      return send(res, 404, { error: "Not found" });
    }

    if (method === "POST" && path === "/auth/sign-out") {
      if (!session) return send(res, 204, undefined);
      auth.endSession(session.id);
      d.open.end([session.id], res);
      if (session.kind === "cookie") return sendWithCookie(res, 204, undefined, sessionCookie(req, "", 0));
      return send(res, 204, undefined);
    }
    if (method === "GET" && path === "/auth/me") {
      const account = session?.accountId ? auth.account(session.accountId) : undefined;
      return send(res, 200, {
        account: account
          ? { id: account.id, name: account.name, createdAt: account.createdAt, role: account.role }
          : null,
        session: session ? { kind: session.kind, deviceId: session.deviceId ?? null } : { kind: who.kind },
      });
    }
    if (method === "PUT" && path === "/auth/password") {
      const account = session?.accountId ? auth.account(session.accountId) : undefined;
      if (!session || !account) return send(res, 403, { error: "Sign in to change the password." });
      const body = await readJson(req);
      const current = typeof body.current === "string" ? body.current : "";
      const next = typeof body.next === "string" ? body.next : "";
      if (!(await verifyPassword(current, account.passwordHash))) {
        return send(res, 403, { error: "The current password isn't right." });
      }
      const problem = passwordProblem(next);
      if (problem) return send(res, 400, { error: problem });
      const ended = auth.setPassword(account.id, await hashPassword(next), session.id);
      d.open.end(ended);
      return send(res, 204, undefined);
    }
    if (method === "GET" && path === "/devices") return send(res, 200, auth.devices(session?.deviceId, mine));
    if (path === "/devices/current/push" && (method === "PUT" || method === "DELETE")) {
      // Only a paired device has a device to register (#177).
      const deviceId = session?.deviceId;
      if (!deviceId) return send(res, 400, { error: "Only a paired device can get push notifications." });
      if (method === "DELETE") {
        auth.clearPush(deviceId);
        return send(res, 204, undefined);
      }
      const body = await readJson(req);
      const kind = PUSH_KINDS.find((k) => k === body.kind);
      const target = typeof body.target === "string" ? body.target.trim() : "";
      if (!kind) return send(res, 400, { error: "kind must be ntfy, apns or fcm" });
      if (!target || target.length > 4096) return send(res, 400, { error: "target must be the push address or token" });
      if (kind === "ntfy") {
        const problem = endpointProblem(target);
        if (problem) return send(res, 400, { error: problem });
      }
      auth.setPush(deviceId, kind, target);
      return send(res, 204, undefined);
    }
    if (method === "DELETE" && parts[0] === "devices" && parts[1] && parts.length === 2) {
      const ended = auth.removeDevice(parts[1], mine);
      if (!ended) return send(res, 404, { error: "No device with that id" });
      d.open.end(ended, res);
      return send(res, 204, undefined);
    }
    if (method === "POST" && path === "/pairing") {
      const { code, expiresAt } = auth.newPairingCode(session?.accountId, session?.id);
      const gateway = d.publicUrl ?? `http://${req.headers.host ?? "127.0.0.1"}`;
      const offer: PairingOffer = {
        code,
        expiresAt: new Date(expiresAt).toISOString(),
        url: `smartyprompts://pair?gateway=${encodeURIComponent(gateway)}&code=${code}`,
      };
      return send(res, 200, offer);
    }
    return send(res, 404, { error: "Not found" });
  } catch (err) {
    if (err instanceof AuthError) return send(res, err.status, { error: err.message });
    throw err;
  }
}

function sendLibrary(res: ServerResponse, r: LibraryResponse): void {
  if ("page" in r) {
    res.writeHead(200, r.headers);
    res.end(r.page);
    return;
  }
  if (r.status === 204) {
    res.writeHead(204).end();
    return;
  }
  send(res, r.status, r.body);
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

/** A request's body as bytes, unparsed (#351: webhook signatures are over the raw body). */
async function readRaw(req: IncomingMessage, max = MAX_BODY): Promise<Uint8Array> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > max) throw new Error(TOO_LARGE);
    chunks.push(chunk as Buffer);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

/** Headers by lower-case name, repeated ones joined with ", ". */
function plainHeaders(req: IncomingMessage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined) continue;
    out[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : v;
  }
  return out;
}

async function readJson(req: IncomingMessage, max = MAX_BODY): Promise<Record<string, unknown>> {
  const given = givenBodies.get(req);
  if (given) return given;
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > max) throw new Error(TOO_LARGE);
    chunks.push(chunk as Buffer);
  }
  if (!chunks.length) return {};
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * A bot's computer as the panel sees it. With `wake` (a signal for the request), it's started first, made if need be;
 * without, it's only read: its state, and its desktop when it's running (none if that can't be read just now).
 */
async function botComputer(
  computers: ComputerManager | undefined,
  botId: string,
  wake?: AbortSignal,
): Promise<BotComputerStatus> {
  if (!computers?.status || !computers.desktop || !computers.desktopInfo) return { kind: "folder" };
  const desktopOf = ({ port, password }: { port: number; password: string }) => ({
    url: `ws://127.0.0.1:${port}`,
    password,
  });
  if (wake) return { kind: "container", state: "awake", desktop: desktopOf(await computers.desktop(botId, wake)) };
  const state = await computers.status(botId);
  if (state !== "awake") return { kind: "container", state };
  const found = await computers.desktopInfo(botId).catch(() => undefined);
  return found ? { kind: "container", state, desktop: desktopOf(found) } : { kind: "container", state };
}

/** A bot's routines (#33): `rest` is what follows /bots/:id/routines. */
async function handleRoutines(
  req: IncomingMessage,
  res: ServerResponse,
  d: Deps,
  bot: Bot,
  rest: string[],
  method: string,
  acl: TeamAccess,
): Promise<void> {
  const routines = d.routines;
  if (!routines) return send(res, 404, { error: "This gateway doesn't run routines." });
  const base = d.webhookBase?.();
  const view = (r: Routine) => ({ ...routines.view(r, base), sharing: acl.sharing("routine", r.id, bot.id) });
  if (rest.length === 0 && method === "GET") {
    return send(
      res,
      200,
      routines
        .list(bot.id)
        .filter((r) => acl.routine(r.id, bot.id))
        .map(view),
    );
  }
  const target = rest[0] ? routines.get(rest[0]) : undefined;
  if (rest[0] && target && target.botId === bot.id) {
    if (!acl.routine(target.id, bot.id)) return send(res, 404, { error: "Unknown routine" });
    if (rest[1] === "sharing" && rest.length === 2 && method === "PUT") {
      if (!acl.routine(target.id, bot.id, "admin")) return send(res, 403, { error: "Only its owner can share it." });
      return setSharing(req, res, d, acl, "routine", target.id, bot.id);
    }
    // Running a shared routine is using it; changing or removing it needs more.
    // On a team bot (#399) the bot's editors may remove one: a member's removal is a proposal they approve.
    const level = rest[1] === "run" ? "see" : method === "DELETE" && !bot.team ? "admin" : "edit";
    if (!acl.routine(target.id, bot.id, level)) return send(res, 403, { error: "You can't change this routine." });
    if (method === "DELETE" && rest.length === 1) d.auth?.dropOwnership("routine", target.id);
  }
  try {
    if (rest.length === 0 && method === "POST") {
      const b = await readJson(req);
      if (b.schedule !== undefined && typeof b.schedule !== "string") {
        return send(res, 400, { error: "schedule must be text" });
      }
      if (b.webhook !== undefined && typeof b.webhook !== "boolean") {
        return send(res, 400, { error: "webhook must be true or false" });
      }
      const email = b.email === undefined ? undefined : readEmailTrigger(b.email);
      if (typeof email === "string") return send(res, 400, { error: email });
      if (email && !ownsMailbox(d, acl.ownerForNew(), email.mailboxId)) {
        return send(res, 400, { error: NOT_YOUR_MAILBOX });
      }
      const created = routines.create(bot.id, {
        name: typeof b.name === "string" ? b.name : "",
        prompt: typeof b.prompt === "string" ? b.prompt : "",
        ...(typeof b.schedule === "string" ? { schedule: b.schedule } : {}),
        ...(b.webhook === true ? { webhook: true } : {}),
        ...(email ? { email } : {}),
        ...(bot.team ? { forTeam: true } : {}),
      });
      // A team bot's routine is the team's (#400); its maker still owns it, and its runs are theirs.
      const visibility = bot.team ? "team" : "private";
      d.auth?.setOwnership("routine", created.id, { ownerId: acl.ownerForNew(), visibility });
      return send(res, 201, view(created));
    }
    const routine = rest[0] ? routines.get(rest[0]) : undefined;
    if (!routine || routine.botId !== bot.id) return send(res, 404, { error: "Unknown routine" });
    if (rest.length === 1 && method === "PATCH") {
      const change = readRoutineChange(await readJson(req));
      if (typeof change === "string") return send(res, 400, { error: change });
      // A routine reads its owner's mailboxes only (#285), whoever edits it.
      const ownerId = acl.sharing("routine", routine.id, bot.id).ownerId;
      if (change.email && !ownsMailbox(d, ownerId, change.email.mailboxId)) {
        return send(res, 400, { error: NOT_YOUR_MAILBOX });
      }
      return send(res, 200, routines.view(routines.update(routine.id, change), base));
    }
    if (rest.length === 1 && method === "DELETE") {
      routines.remove(routine.id);
      res.writeHead(204).end();
      return;
    }
    if (rest.length === 2 && rest[1] === "run" && method === "POST") {
      const { runId, done } = d.gateway.runRoutine(routine, "manual");
      done.catch((err: unknown) => console.error(`Routine ${routine.id}'s run failed:`, err));
      return send(res, 202, { runId });
    }
  } catch (err) {
    if (err instanceof RoutineError) return send(res, 400, { error: err.message });
    if (err instanceof BotBusyError) return send(res, 409, { error: err.message });
    if (err instanceof SecretStoreUnavailableError) return send(res, 503, { error: err.message });
    throw err;
  }
  return send(res, 404, { error: "Not found" });
}

/** A posted routine change, checked: the change, or what's wrong with it. */
function readRoutineChange(b: Record<string, unknown>): RoutineChange | string {
  const change: RoutineChange = {};
  for (const key of ["name", "prompt"] as const) {
    const v = b[key];
    if (v === undefined) continue;
    if (typeof v !== "string") return `${key} must be text`;
    change[key] = v;
  }
  const schedule = b.schedule;
  if (schedule !== undefined) {
    if (schedule !== null && typeof schedule !== "string") return "schedule must be text, or null to remove it";
    change.schedule = schedule;
  }
  for (const key of ["webhook", "paused"] as const) {
    const v = b[key];
    if (v === undefined) continue;
    if (typeof v !== "boolean") return `${key} must be true or false`;
    change[key] = v;
  }
  if (b.roles !== undefined) {
    const roles = b.roles === null ? null : parseRoles(b.roles);
    if (typeof roles === "string") return roles;
    change.roles = roles && Object.keys(roles).length ? roles : null;
  }
  if (b.email !== undefined) {
    const email = b.email === null ? null : readEmailTrigger(b.email);
    if (typeof email === "string") return email;
    change.email = email;
  }
  return change;
}

const NOT_YOUR_MAILBOX = "That mailbox isn't connected. Add it in Settings › Mailboxes first.";

/** Whether a mailbox is stored for the person `ownerId` (null: no team), so a routine of theirs may read it (#285). */
function ownsMailbox(d: Deps, ownerId: string | null, mailboxId: string): boolean {
  if (!d.mail) return true; // the routine store says the mailbox isn't connected
  const key = mailboxKey(dataOwner(ownerId ?? undefined, d.auth?.unrecordedOwnerId()));
  return d.mail.store.get(key, mailboxId) !== undefined;
}

/** A posted email trigger's shape (#281), or what's wrong with it; the store checks the values. */
function readEmailTrigger(v: unknown): EmailTrigger | string {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return "email must be an object";
  const e = v as Record<string, unknown>;
  if (typeof e.mailboxId !== "string") return "email.mailboxId must be text";
  if (!Array.isArray(e.from) || !e.from.every((f) => typeof f === "string")) return "email.from must be a list of text";
  if (e.subjectContains !== undefined && typeof e.subjectContains !== "string") {
    return "email.subjectContains must be text";
  }
  if (e.saveAttachments !== undefined && typeof e.saveAttachments !== "boolean") {
    return "email.saveAttachments must be true or false";
  }
  return {
    mailboxId: e.mailboxId,
    from: e.from as string[],
    ...(typeof e.subjectContains === "string" ? { subjectContains: e.subjectContains } : {}),
    ...(e.saveAttachments === true ? { saveAttachments: true } : {}),
  };
}

/** The vault's routes (#35): `rest` is what follows /vault. */
async function handleVault(
  req: IncomingMessage,
  res: ServerResponse,
  d: Deps,
  rest: string[],
  method: string,
  owner: DataOwner,
  acl: TeamAccess,
): Promise<void> {
  const vault = d.vault;
  if (!vault) return send(res, 404, { error: "This gateway has no vault." });
  // Each person's vault is theirs alone (#285); standing grants only to bots they can see.
  const hiddenGrant = (input: VaultInput) => (input.grants ?? []).find((b) => !acl.bot(b));
  try {
    if (rest.length === 0 && method === "GET") {
      return send(
        res,
        200,
        vault.list().filter((i) => owns(owner, i.personId)),
      );
    }
    if (rest.length === 0 && method === "POST") {
      const input = readVaultInput(await readJson(req));
      if (typeof input === "string") return send(res, 400, { error: input });
      if (hiddenGrant(input)) return send(res, 400, { error: "There's no such bot." });
      return send(res, 201, vault.create(input, owner?.id));
    }
    const item = rest.length === 1 && rest[0] ? vault.get(rest[0]) : undefined;
    const found = item && owns(owner, item.personId) ? item : undefined;
    if (!found) return send(res, 404, { error: "That item isn't in the vault." });
    if (method === "GET") return send(res, 200, { item: found, details: vault.details(found.id) });
    if (method === "PUT") {
      const input = readVaultInput(await readJson(req));
      if (typeof input === "string") return send(res, 400, { error: input });
      if (hiddenGrant(input)) return send(res, 400, { error: "There's no such bot." });
      return send(res, 200, vault.update(found.id, input));
    }
    if (method === "DELETE") {
      vault.remove(found.id);
      res.writeHead(204).end();
      return;
    }
  } catch (err) {
    if (err instanceof VaultError) return send(res, 400, { error: err.message });
    if (err instanceof SecretStoreUnavailableError) return send(res, 503, { error: err.message });
    throw err;
  }
  return send(res, 404, { error: "Not found" });
}

const VAULT_STRINGS = ["title", "username", "password", "notes", "holder", "number", "cvc", "name", "email", "phone"];
const ADDRESS_FIELDS = ["line1", "line2", "city", "region", "postalCode", "country"];

/** A vault item's shape from a request body, or what's wrong with it; the store checks the values. */
export function readVaultInput(body: unknown): VaultInput | string {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return "Send the item as a JSON object.";
  const b = body as Record<string, unknown>;
  if (!VAULT_KINDS.includes(b.kind as VaultKind)) return "kind must be login, card or contact.";
  if (typeof b.title !== "string") return "title must be a string.";
  for (const key of VAULT_STRINGS) {
    if (b[key] !== undefined && typeof b[key] !== "string") return `${key} must be a string.`;
  }
  for (const key of ["expMonth", "expYear"]) {
    if (b[key] !== undefined && typeof b[key] !== "number") return `${key} must be a number.`;
  }
  for (const key of ["sites", "grants"]) {
    const v = b[key];
    if (v !== undefined && !(Array.isArray(v) && v.every((x) => typeof x === "string"))) {
      return `${key} must be a list of strings.`;
    }
  }
  for (const key of ["billing", "address"]) {
    const v = b[key];
    if (v === undefined) continue;
    if (typeof v !== "object" || v === null || Array.isArray(v)) return `${key} must be an address.`;
    const a = v as Record<string, unknown>;
    if (ADDRESS_FIELDS.some((f) => a[f] !== undefined && typeof a[f] !== "string")) {
      return `${key}'s fields must be strings.`;
    }
  }
  return b as unknown as VaultInput;
}

/** The connected apps' routes (#34): `rest` is what follows /connectors. */
async function handleConnectors(
  req: IncomingMessage,
  res: ServerResponse,
  d: Deps,
  rest: string[],
  method: string,
  owner: DataOwner,
  acl: TeamAccess,
): Promise<void> {
  const c = d.connectors;
  if (!c) return send(res, 404, { error: "This gateway doesn't connect apps." });
  const { store, hub } = c;
  // Each person's connected apps are theirs (#285), for bots they can see. An app started by a command runs on
  // the gateway's computer, so only the team's owner and admins add those.
  const hiddenBot = (bots: "all" | string[] | undefined) =>
    Array.isArray(bots) ? bots.find((b) => !acl.bot(b)) : undefined;
  try {
    if (rest.length === 0 && method === "GET")
      return send(
        res,
        200,
        store
          .list()
          .filter((x) => owns(owner, x.personId))
          .map((x) => hub.view(x)),
      );
    if (rest.length === 1 && rest[0] === "catalog" && method === "GET") return send(res, 200, CATALOG);
    if (rest.length === 0 && method === "POST") {
      const input = readNewConnector(await readJson(req));
      if (typeof input === "string") return send(res, 400, { error: input });
      if (input.transport.kind === "command" && !canChangeGateway(acl.person)) {
        return send(res, 403, { error: "Only the team's owner and admins can add apps that run on this computer." });
      }
      if (hiddenBot(input.bots)) return send(res, 400, { error: "There's no such bot." });
      return send(res, 201, hub.view(store.create(input, owner?.id)));
    }
    const mine = rest[0] ? store.get(rest[0]) : undefined;
    const found = mine && owns(owner, mine.personId) ? mine : undefined;
    if (!found) return send(res, 404, { error: "Unknown app" });
    if (rest.length === 1 && method === "PATCH") {
      const change = readConnectorChange(await readJson(req));
      if (typeof change === "string") return send(res, 400, { error: change });
      if (hiddenBot(change.bots)) return send(res, 400, { error: "There's no such bot." });
      const updated = store.update(found.id, change);
      // A new environment, headers or turning off: the running connection goes; the next use starts afresh.
      if (change.env !== undefined || change.headers !== undefined || change.enabled === false)
        await hub.close(found.id);
      return send(res, 200, hub.view(updated));
    }
    if (rest.length === 1 && method === "DELETE") {
      await hub.forget(found.id);
      store.remove(found.id);
      res.writeHead(204).end();
      return;
    }
    if (rest.length === 2 && method === "POST") {
      if (rest[1] === "refresh") {
        await hub.refresh(found);
        return send(res, 200, hub.view(store.get(found.id) ?? found));
      }
      if (rest[1] === "sign-in")
        return send(res, 200, await hub.signIn(found, acl.person.kind === "person" ? acl.person.id : undefined));
      if (rest[1] === "sign-out") {
        await hub.signOut(found);
        return send(res, 200, hub.view(found));
      }
    }
  } catch (err) {
    if (err instanceof ConnectorError) return send(res, 400, { error: err.message });
    if (err instanceof SecretStoreUnavailableError) return send(res, 503, { error: err.message });
    if (rest[1] === "sign-in" && err instanceof Error) return send(res, 502, { error: err.message });
    throw err;
  }
  return send(res, 404, { error: "Not found" });
}

const isStrings = (v: unknown): v is Record<string, string> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && Object.values(v).every((x) => typeof x === "string");

function readBots(v: unknown): "all" | string[] | undefined | null {
  if (v === undefined) return undefined;
  if (v === "all") return "all";
  return Array.isArray(v) && v.every((b) => typeof b === "string") ? v : null;
}

/** A posted new connector, checked: the input, or what's wrong with it. */
function readNewConnector(b: Record<string, unknown>): NewConnector | string {
  if (typeof b.name !== "string") return "name is required";
  if (b.catalogId !== undefined && (typeof b.catalogId !== "string" || !catalogEntry(b.catalogId))) {
    return "Unknown catalog entry";
  }
  const t = b.transport as Record<string, unknown> | undefined;
  let transport: NewConnector["transport"];
  if (t?.kind === "command" && typeof t.command === "string") {
    if (t.args !== undefined && !(Array.isArray(t.args) && t.args.every((a) => typeof a === "string"))) {
      return "args must be a list of text";
    }
    transport = { kind: "command", command: t.command, ...(Array.isArray(t.args) ? { args: t.args as string[] } : {}) };
  } else if (t?.kind === "url" && typeof t.url === "string") {
    transport = { kind: "url", url: t.url };
  } else return 'transport must be {kind: "command", command, args?} or {kind: "url", url}';
  if (b.env !== undefined && !isStrings(b.env)) return "env must map names to text";
  if (b.headers !== undefined && !isStrings(b.headers)) return "headers must map names to text";
  const bots = readBots(b.bots);
  if (bots === null) return 'bots must be "all" or a list of bot ids';
  return {
    name: b.name,
    ...(typeof b.catalogId === "string" ? { catalogId: b.catalogId } : {}),
    transport,
    ...(isStrings(b.env) ? { env: b.env } : {}),
    ...(isStrings(b.headers) ? { headers: b.headers } : {}),
    ...(bots ? { bots } : {}),
  };
}

/** A posted connector change, checked. */
function readConnectorChange(b: Record<string, unknown>): ConnectorChange | string {
  const change: ConnectorChange = {};
  if (b.name !== undefined) {
    if (typeof b.name !== "string") return "name must be text";
    change.name = b.name;
  }
  if (b.enabled !== undefined) {
    if (typeof b.enabled !== "boolean") return "enabled must be true or false";
    change.enabled = b.enabled;
  }
  const bots = readBots(b.bots);
  if (bots === null) return 'bots must be "all" or a list of bot ids';
  if (bots) change.bots = bots;
  if (b.permissions !== undefined) {
    const p = b.permissions;
    if (typeof p !== "object" || p === null || Array.isArray(p))
      return "permissions must map tool names to a permission";
    const out: Record<string, ToolPermission | null> = {};
    for (const [tool, v] of Object.entries(p)) {
      if (v !== null && !(TOOL_PERMISSIONS as readonly unknown[]).includes(v)) {
        return 'Each permission must be "allow", "ask", "block" or null';
      }
      out[tool] = v as ToolPermission | null;
    }
    change.permissions = out;
  }
  if (b.env !== undefined) {
    if (!isStrings(b.env)) return "env must map names to text";
    change.env = b.env;
  }
  if (b.headers !== undefined) {
    if (!isStrings(b.headers)) return "headers must map names to text";
    change.headers = b.headers;
  }
  return change;
}

/** Where sign-ins come back to: the webhook listener locally, the main listener on a server (#306). */
export interface OAuthCallbackDeps {
  connectors?: { store: Pick<ConnectorStore, "get">; hub: Pick<ConnectorHub, "finishSignIn"> };
  ownApps?: readonly Pick<OwnAppIntegrations, "owns" | "finishSignIn">[];
}

/**
 * GET /oauth/callback: finishes the sign-in its state names. `caller` is the account the browser is signed in as,
 * if any: a sign-in someone else started is refused (#306).
 */
async function answerOAuthCallback(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  d: OAuthCallbackDeps,
  caller: string | undefined,
): Promise<void> {
  if (req.method !== "GET") return send(res, 405, { error: "Use GET." });
  const q = url.searchParams;
  const state = q.get("state") ?? "";
  const code = q.get("code") ?? undefined;
  const error = q.get("error_description") ?? q.get("error") ?? undefined;
  // A Google or Microsoft sign-in (#289, #290) by its state; anything else is a connector's.
  const own = d.ownApps?.find((p) => p.owns(state));
  const r = own
    ? await own.finishSignIn(state, code, error, undefined, caller)
    : d.connectors
      ? await d.connectors.hub.finishSignIn(state, code, error, (id) => d.connectors?.store.get(id), caller)
      : { ok: false, message: "This sign-in has expired. Start it again from SmartyPrompts." };
  console.log(`Sign-in came back: ${r.ok ? "connected" : "not connected"}`);
  res.writeHead(r.ok ? 200 : 400, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  res.end(signInPage(r.ok, r.message));
}

/** The page the browser shows when a sign-in comes back. */
function signInPage(ok: boolean, message: string): string {
  const esc = (s: string) =>
    s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] ?? ch);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>SmartyPrompts</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>body{font:16px/1.5 system-ui,sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;
background:Canvas;color:CanvasText}main{max-width:32rem;padding:2rem}h1{font-size:1.25rem}</style></head>
<body><main><h1>${ok ? "You're signed in" : "Sign-in didn't finish"}</h1><p>${esc(message)}</p></main></body></html>`;
}

/** The most a webhook may send (#33). */
export const MAX_WEBHOOK_BODY = 64 * 1024;
/** How much of a webhook over the limit is read before the connection is cut. */
const MAX_DRAIN = 1024 * 1024;

export interface WebhookDeps {
  routines: RoutineStore;
  gateway: Pick<Gateway, "runRoutine">;
  /** Connected apps' sign-ins come back here (#34): this listener's port stays the same between launches. */
  connectors?: { store: Pick<ConnectorStore, "get">; hub: Pick<ConnectorHub, "finishSignIn"> };
  /** Google and Microsoft sign-ins with the person's own app (#289, #290) come back to the same path. */
  ownApps?: readonly Pick<OwnAppIntegrations, "owns" | "finishSignIn">[];
}

/**
 * The routines' webhooks (#33), on a listener of their own: the gateway's port and token change every launch, and a
 * webhook's URL mustn't. POST /hooks/<routineId>/<token>: the body (any type, 64 KB at most) is the run's data. The
 * token is never logged; a wrong one and an unknown routine get the same 404.
 */
export function createWebhookServer(d: WebhookDeps): Server {
  return createServer((req, res) => {
    handleWebhook(req, res, d).catch((err) => {
      console.error("A webhook failed:", err);
      if (!res.headersSent) send(res, 500, { error: "Internal error" });
      else res.end();
    });
  });
}

async function handleWebhook(req: IncomingMessage, res: ServerResponse, d: WebhookDeps): Promise<void> {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (url.pathname === CALLBACK_PATH && (d.connectors || d.ownApps?.length)) {
    return answerOAuthCallback(req, res, url, d, undefined);
  }
  const parts = url.pathname.split("/").filter(Boolean);
  const [hooks, id, token] = parts;
  if (hooks !== "hooks" || parts.length !== 3 || !id || !token) return send(res, 404, { error: "Not found" });
  if (req.method !== "POST") {
    res.setHeader("allow", "POST");
    return send(res, 405, { error: "Send a POST." });
  }
  const routine = d.routines.get(id);
  if (!routine || !d.routines.tokenMatches(id, token)) {
    console.warn("Webhook: no routine with that id and token");
    return send(res, 404, { error: "Not found" });
  }
  const refuse = (why: string) => {
    console.log(`Webhook for routine ${id}: refused (${why})`);
    res.setHeader("retry-after", "60");
    return send(res, 409, { error: why });
  };
  if (routine.paused) return refuse("This routine is paused.");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    // Over the limit: the rest is read and dropped (up to a point), so the sender gets the answer rather than a
    // connection cut while it's still sending.
    if (size > MAX_DRAIN) {
      req.destroy();
      return;
    }
    if (size <= MAX_WEBHOOK_BODY) chunks.push(chunk as Buffer);
  }
  if (size > MAX_WEBHOOK_BODY) {
    console.log(`Webhook for routine ${id}: refused (over 64 KB)`);
    return send(res, 413, { error: "Send at most 64 KB." });
  }
  const payload = Buffer.concat(chunks).toString("utf8");
  try {
    const { runId, done } = d.gateway.runRoutine(routine, "webhook", payload.trim() ? { payload } : {});
    done.catch((err: unknown) => console.error(`Routine ${id}'s run failed:`, err));
    console.log(`Webhook for routine ${id}: started run ${runId}`);
    return send(res, 202, { runId });
  } catch (err) {
    if (err instanceof BotBusyError) return refuse("The bot is busy; try again in a minute.");
    if (err instanceof BotNotFoundError) return send(res, 404, { error: "Not found" });
    throw err;
  }
}

/** A helper's results carry a command's output: more than other bodies. */
const MAX_LOCAL_BODY = 8_000_000;

/** The local executor's routes (#30). */
async function handleLocal(
  req: IncomingMessage,
  res: ServerResponse,
  d: Deps,
  url: URL,
  parts: string[],
  method: string,
): Promise<void> {
  const local = d.local;
  if (!local) return send(res, 404, { error: "This gateway doesn't take requests for your computer." });
  const route = `${method} ${parts.slice(1, 2).join("/")}`;
  if (route === "GET status" && parts.length === 2) return send(res, 200, local.status());
  if (route === "POST hello" && parts.length === 2) {
    const hello = parseHello(await readJson(req));
    if (!hello)
      return send(res, 400, { error: "A hello needs machineId, name, platform, shell, localRoot and capabilities." });
    const session = local.hello(hello);
    if (!session) return send(res, 409, { error: "Another computer is connected to this gateway." });
    return send(res, 200, { session });
  }
  if (route === "POST poll" && parts.length === 2) {
    const body = await readJson(req);
    const ack = Array.isArray(body.ack) ? body.ack.filter((a): a is string => typeof a === "string") : [];
    if (typeof body.session !== "string") return send(res, 400, { error: "session is required." });
    // The helper hanging up ends the wait.
    const gone = new AbortController();
    res.on("close", () => gone.abort());
    const got = await local.poll(body.session, ack, gone.signal);
    if (got === "gone") return send(res, 409, { error: "Say hello again." });
    return send(res, 200, { requests: got });
  }
  if (route === "POST respond" && parts.length === 2) {
    const body = await readJson(req, MAX_LOCAL_BODY);
    const frames = Array.isArray(body.frames) ? body.frames.filter(isFrame) : undefined;
    if (typeof body.session !== "string" || !frames)
      return send(res, 400, { error: "session and frames are required." });
    if (local.respond(body.session, frames) === "gone") return send(res, 409, { error: "Say hello again." });
    res.writeHead(204).end();
    return;
  }
  if (route === "POST bye" && parts.length === 2) {
    const body = await readJson(req);
    if (typeof body.session === "string") local.bye(body.session);
    res.writeHead(204).end();
    return;
  }
  if (parts[1] === "files" && parts[2] && parts.length === 3 && (method === "PUT" || method === "GET")) {
    const session = url.searchParams.get("session") ?? "";
    let requestId: string;
    try {
      requestId = decodeURIComponent(parts[2]);
    } catch {
      return send(res, 400, { error: "No such transfer." });
    }
    try {
      if (method === "PUT") return send(res, 200, { bytes: await local.receiveUpload(session, requestId, req) });
      const file = local.sendDownload(session, requestId);
      // Before it opens; once sending, pipeline below reports errors.
      file.once("error", (err) => {
        if (res.headersSent) return;
        console.error(`Couldn't open ${requestId}'s file:`, err);
        send(res, 500, { error: "Couldn't read the file." });
      });
      file.once("open", () => {
        res.writeHead(200, { "content-type": "application/octet-stream" });
        // pipeline closes the file when the helper hangs up early, which pipe() wouldn't (a lock, on Windows).
        pipeline(file, res).catch((err: NodeJS.ErrnoException) => {
          if (err.code !== "ERR_STREAM_PREMATURE_CLOSE") console.error(`Couldn't send ${requestId}'s file:`, err);
        });
      });
      res.once("close", () => file.destroy());
      return;
    } catch (err) {
      if (err instanceof FileRefused) return send(res, 400, { error: err.message });
      throw err;
    }
  }
  return send(res, 404, { error: "Not found" });
}

function parseHello(b: Record<string, unknown>): LocalHello | undefined {
  const { machineId, name, platform, shell, localRoot, capabilities } = b;
  const strings = [machineId, name, platform, shell, localRoot];
  if (!strings.every((v) => typeof v === "string" && v !== "")) return undefined;
  if (!Array.isArray(capabilities) || !capabilities.every((c) => typeof c === "string")) return undefined;
  return {
    machineId: machineId as string,
    name: name as string,
    platform: platform as string,
    shell: shell as string,
    localRoot: localRoot as string,
    capabilities: capabilities as string[],
  };
}

function isFrame(v: unknown): v is LocalFrame {
  if (!v || typeof v !== "object") return false;
  const f = v as Record<string, unknown>;
  if (typeof f.requestId !== "string") return false;
  switch (f.type) {
    case "output":
      return typeof f.text === "string";
    case "error":
      return typeof f.message === "string";
    case "refused":
      return typeof f.reason === "string";
    case "done":
      return (
        (f.exitCode === undefined || f.exitCode === null || typeof f.exitCode === "number") &&
        (f.bytes === undefined || typeof f.bytes === "number")
      );
    default:
      return false;
  }
}

/**
 * Starts the webhooks' listener (#33) on 127.0.0.1 and the port it had last time, so their URLs stay the same. When
 * another program has taken that port, a new one is picked and kept: the app shows the new URLs. Undefined when it
 * can't listen at all (webhooks are off; everything else works).
 */
export async function listenForWebhooks(
  server: Server,
  routines: Pick<RoutineStore, "webhookPort" | "setWebhookPort">,
): Promise<number | undefined> {
  const listen = (wanted: number) =>
    new Promise<number>((resolve, reject) => {
      const failed = (err: Error) => reject(err);
      server.once("error", failed);
      server.listen(wanted, "127.0.0.1", () => {
        server.off("error", failed);
        const address = server.address();
        resolve(typeof address === "object" && address ? address.port : wanted);
      });
    });
  const saved = routines.webhookPort();
  let port: number;
  try {
    port = await listen(saved ?? 0);
  } catch (err) {
    if (saved === undefined) {
      console.error("Routine webhooks are off: couldn't listen.", err);
      return undefined;
    }
    console.warn(`Routine webhooks: port ${saved} is taken; picking another, so their URLs change.`);
    try {
      port = await listen(0);
    } catch (again) {
      console.error("Routine webhooks are off: couldn't listen.", again);
      return undefined;
    }
  }
  routines.setWebhookPort(port);
  console.log(`Routine webhooks on http://127.0.0.1:${port}`);
  return port;
}

/** Push settings (#177): whether APNs and FCM are set up, and saving their credentials. Never sends a key back. */
async function handlePushSettings(
  req: IncomingMessage,
  res: ServerResponse,
  parts: string[],
  method: string,
  d: Deps,
): Promise<void> {
  const secrets = d.pushSecrets;
  if (!secrets) return send(res, 404, { error: "Push isn't available here." });
  const has = (account: string, parse: (raw: string | undefined) => unknown) => {
    try {
      return parse(secrets.get(account)) !== undefined;
    } catch {
      return false;
    }
  };
  if (method === "GET" && parts.length === 2 && parts[1] === "settings") {
    return send(res, 200, {
      ntfy: true,
      apns: { configured: has(APNS_SECRET, parseApnsCredentials) },
      fcm: { configured: has(FCM_SECRET, parseFcmCredentials) },
    });
  }
  if (parts.length === 2 && (parts[1] === "apns" || parts[1] === "fcm")) {
    const account = parts[1] === "apns" ? APNS_SECRET : FCM_SECRET;
    if (method === "DELETE") {
      secrets.delete(account);
      return send(res, 204, undefined);
    }
    if (method === "PUT") {
      const body = await readJson(req);
      const value =
        parts[1] === "apns"
          ? JSON.stringify({
              teamId: body.teamId,
              keyId: body.keyId,
              privateKey: body.privateKey,
              bundleId: body.bundleId,
              production: body.production === true,
            })
          : typeof body.serviceAccount === "string"
            ? body.serviceAccount
            : JSON.stringify(body.serviceAccount ?? null);
      const ok = parts[1] === "apns" ? parseApnsCredentials(value) : parseFcmCredentials(value);
      if (!ok) {
        return send(res, 400, {
          error:
            parts[1] === "apns"
              ? "Give teamId, keyId, privateKey (the .p8 file), bundleId and production."
              : "Give serviceAccount: the service account JSON from Firebase.",
        });
      }
      secrets.set(account, value);
      return send(res, 200, { configured: true });
    }
  }
  return send(res, 404, { error: "Not found" });
}

class AudioError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** A request body of audio (#36): its type from the header, at most MAX_AUDIO_BYTES. */
async function readAudio(req: IncomingMessage): Promise<{ data: Uint8Array; mimeType: string }> {
  const mimeType =
    String(req.headers["content-type"] ?? "")
      .split(";")[0]
      ?.trim() ?? "";
  if (!/^audio\/[\w.+-]+$/.test(mimeType)) throw new AudioError("Send the audio with an audio/... content type.", 415);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_AUDIO_BYTES) throw new AudioError("The audio is too long.", 413);
    chunks.push(c as Buffer);
  }
  if (!size) throw new AudioError("There's no audio in the request.", 400);
  return { data: new Uint8Array(Buffer.concat(chunks)), mimeType };
}

/** Who turned a Library switch on (#274), for the item's index: an account or device id, or the launching app. */
/**
 * Whether whoever made a public link can still see its item. `by` is an account id for a team member; anything
 * else (this computer, a device paired with no account) is local mode, which sees everything.
 */
function makerSees(d: Deps, by: string | undefined, botId: string, itemId: string): boolean {
  if (!d.auth || by === undefined) return true;
  const account = d.auth.account(by);
  if (!account) {
    // A label ("this computer") or a device paired with no account is local; a removed person's id is nobody.
    if (!isUuid(by)) return true;
    return d.auth.devices().some((x) => x.id === by);
  }
  return new TeamAccess({ kind: "person", id: account.id, role: account.role }, d.auth).libraryItem(botId, itemId);
}

const isUuid = (s: string): boolean => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

function grantedBy(who: Who): string {
  if (who.kind === "session") return who.session.accountId ?? who.session.deviceId ?? "a signed-in session";
  return "this computer";
}
