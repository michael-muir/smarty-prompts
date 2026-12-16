// Gateway entry point: wires the bot registry, transcript store, providers and HTTP server, then listens.

import { join, resolve } from "node:path";
import { mergeRoles } from "./agent/roles.ts";
import { RolesStore } from "./agent/roles-store.ts";
import { TeamAccess } from "./auth/access.ts";
import { createFirstAccount, readLine, resetPassword } from "./auth/reset.ts";
import { AuthStore } from "./auth/store.ts";
import { checkBind, httpWarning } from "./bind.ts";
import { BotRegistry } from "./bots.ts";
import { discordFactory } from "./bridges/discord.ts";
import { emailFactory } from "./bridges/email.ts";
import { BridgeManager } from "./bridges/manager.ts";
import { matrixFactory } from "./bridges/matrix.ts";
import { mayAnswerRun } from "./bridges/people.ts";
import { signalFactory } from "./bridges/signal.ts";
import { gatewaySink } from "./bridges/sink.ts";
import { slackFactory } from "./bridges/slack.ts";
import { BridgeStore } from "./bridges/store.ts";
import { teamsFactory } from "./bridges/teams.ts";
import { telegramFactory } from "./bridges/telegram.ts";
import { whatsappFactory } from "./bridges/whatsapp.ts";
import { workspaceFileIn } from "./bridges/workspace.ts";
import { type ComputerManager, LocalFolderComputers } from "./computer.ts";
import { ConnectorHub } from "./connectors/hub.ts";
import { CALLBACK_PATH } from "./connectors/oauth.ts";
import { ConnectorStore } from "./connectors/store.ts";
import { ContainerComputers, DEFAULT_IMAGE_DIR } from "./container/computers.ts";
import { ContainerCli } from "./container/runtime.ts";
import { ComputerSettingsStore, SleepWatch } from "./container/sleep.ts";
import { BotBusyError, Gateway } from "./gateway.ts";
import { removeLock, writeLock } from "./gateway-lock.ts";
import { GatewaySettingsStore } from "./gateway-settings.ts";
import { createHttpServer, createWebhookServer, listenForWebhooks } from "./http.ts";
import { ApiSourceStore } from "./integrations/api-sources.ts";
import { CatalogConnectionStore } from "./integrations/catalog-store.ts";
import { integrationProviders } from "./integrations/index.ts";
import { GOOGLE, GOOGLE_URLS, googleUrlsAt } from "./integrations/own-app/google.ts";
import { MICROSOFT, MICROSOFT_URLS, microsoftUrlsAt } from "./integrations/own-app/microsoft.ts";
import { OwnAppIntegrations } from "./integrations/own-app/provider.ts";
import { OwnAppStore } from "./integrations/own-app/store.ts";
import { IntegrationRuns } from "./integrations/runs.ts";
import { Credentials, KeychainKeyStore } from "./keys.ts";
import { LibraryStore } from "./library/store.ts";
import { LocalExecutor } from "./local/executor.ts";
import { LocalGate } from "./local/gate.ts";
import type { MailDeps } from "./mail/mailboxes.ts";
import { tokenFrom } from "./mail/rest.ts";
import { MailError } from "./mail/source.ts";
import { MailboxStore } from "./mail/store.ts";
import { MemoryStore } from "./memory/store.ts";
import { ModelLists } from "./model-lists.ts";
import { providerSetup } from "./providers/index.ts";
import { endAllNow } from "./providers/stdio-rpc.ts";
import { apnsSender } from "./push/apns.ts";
import { fcmSender } from "./push/fcm.ts";
import { PushNotifier } from "./push/notifier.ts";
import { ntfySender } from "./push/ntfy.ts";
import { APNS_SECRET, FCM_SECRET } from "./push/types.ts";
import { RoomStore } from "./rooms/store.ts";
import { EmailLog } from "./routines/email-log.ts";
import { EmailWatcher } from "./routines/email-watcher.ts";
import { RoutineScheduler } from "./routines/scheduler.ts";
import { RoutineStore } from "./routines/store.ts";
import { BoatBackend } from "./sandbox/boat.ts";
import { DaytonaBackend } from "./sandbox/daytona.ts";
import { ControlLeases, desktopTools } from "./sandbox/desktop.ts";
import { DockerSandboxProvider } from "./sandbox/docker.ts";
import { E2bBackend } from "./sandbox/e2b.ts";
import { LocalSandboxProvider } from "./sandbox/local.ts";
import { SandboxRegistry, type SandboxVendor, sandboxKeyAccount } from "./sandbox/registry.ts";
import { RemoteSandboxProvider, SandboxIds } from "./sandbox/remote.ts";
import { ScreenGateway } from "./sandbox/screen.ts";
import type { SandboxHandle } from "./sandbox/types.ts";
import { WorkspaceStore } from "./sandbox/workspaces.ts";
import {
  chooseSecretBackend,
  FileKeyStore,
  FileSecretStore,
  probeKeychain,
  rememberedIn,
  SecretFile,
} from "./secret-file.ts";
import { BotSecrets, KeychainSecretStore } from "./secrets.ts";
import { SkillStore } from "./skills/store.ts";
import { startupTimer } from "./startup-timer.ts";
import { TaskStore } from "./tasks/store.ts";
import { teachModel } from "./teach/model.ts";
import { storeSkillSaver } from "./teach/saver.ts";
import { teamInfo } from "./teams/info.ts";
import { dataOwner, mailboxKey, owns } from "./teams/owner.ts";
import { ProposalStore } from "./teams/proposals.ts";
import { TranscriptStore } from "./transcript.ts";
import type { Bot, ComputerStatus } from "./types.ts";
import { VaultStore } from "./vault/store.ts";
import { localSpeech } from "./voice/local.ts";
import { openAISpeech } from "./voice/openai.ts";
import { VoiceSettingsStore } from "./voice/settings.ts";
import { OPENAI_VOICE_SECRET, type SpeechProvider, type SpeechProviderId } from "./voice/types.ts";

/** Each slow startup step's time since the gateway process began, for diagnosing a slow launch (#403). */
const startup = startupTimer();

// An installed app runs the gateway on its own Node (#46); nothing the gateway starts should inherit that switch.
delete process.env.ELECTRON_RUN_AS_NODE;

const dataDir = resolve(process.env.DATA_DIR || "../data");
const port = Number(process.env.PORT || 8787);
const host = process.env.GATEWAY_HOST || "127.0.0.1";
const token = process.env.GATEWAY_TOKEN || undefined;
const webDir = process.env.WEB_DIR ? resolve(process.env.WEB_DIR) : undefined;
const publicUrl = process.env.GATEWAY_PUBLIC_URL || undefined;
/** Set by the app for a gateway that outlives its window (issue 161). */
const lockFile = process.env.GATEWAY_LOCK ? resolve(process.env.GATEWAY_LOCK) : undefined;
if (publicUrl && !/^https?:\/\/[^/]+/.test(publicUrl)) {
  console.error(`GATEWAY_PUBLIC_URL must be an http(s) address, like https://bots.example.com (got "${publicUrl}").`);
  process.exit(1);
}
// Accounts, sessions, devices and pairing codes (#160).
const auth = new AuthStore(join(dataDir, "gateway.db"));

const command = process.argv[2];
if (command === "reset-password" || command === "create-account") {
  const name = process.argv[3];
  if (!name) {
    console.error(`Usage: node src/main.ts ${command} <account name>  (the password on stdin)`);
    process.exit(2);
  }
  try {
    const run = command === "reset-password" ? resetPassword : createFirstAccount;
    console.log(await run(auth, name, await readLine(process.stdin)));
    auth.close();
    process.exit(0);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}

const refusedBind = checkBind(host, token, auth.hasAccount());
if (refusedBind) {
  console.error(refusedBind);
  process.exit(1);
}
const plainHttp = httpWarning(host, publicUrl);
if (plainHttp) console.warn(plainHttp);

const bots = new BotRegistry(dataDir);
// Each bot's files move to DATA_DIR/workspaces/<bot> (#168): copied and checked first; the old folder is renamed,
// not deleted, until a run of that bot succeeds.
const workspaceStore = new WorkspaceStore(dataDir);
const migrated = await workspaceStore.migrate(
  bots.list().map((b) => b.id),
  AbortSignal.timeout(30 * 60_000),
);
if (migrated.moved.length > 0) console.log(`Moved the files of ${migrated.moved.length} bot(s) to their new folder.`);
startup.step("workspace migrate");
const movesToConfirm = new Set(workspaceStore.pendingMoves().map((m) => m.botId));
const store = new TranscriptStore(dataDir);
// Keys and bot secrets: the OS keychain, or an encrypted file on a Linux machine without one (#118).
const secretBackend = chooseSecretBackend(
  process.env,
  process.platform,
  probeKeychain,
  rememberedIn(join(dataDir, "secret-store.txt")),
);
const secretFile = secretBackend.backend === "file" ? new SecretFile(join(dataDir, "secrets")) : undefined;
if (secretFile) console.log(`Keys and bot secrets: an encrypted file in the data folder (${secretBackend.why})`);
const credentials = new Credentials(secretFile ? new FileKeyStore(secretFile) : new KeychainKeyStore());
startup.step("secrets backend");

// Each bot's computer: its own container when Docker or Podman is there and running, else a plain folder.
const cli = new ContainerCli();
const detected = process.env.BOT_COMPUTER === "folder" ? undefined : await cli.detect();
startup.step("container detect");
// Idle computers sleep (#29); never one a run is using. The gateway is made below, so isBusy asks it when it checks.
const computerSettings = new ComputerSettingsStore(dataDir);
// Gateway-wide switches (#369): whether runs a restart cut off carry on by themselves.
const gatewaySettings = new GatewaySettingsStore(dataDir);
const sleep = detected?.ok
  ? new SleepWatch({ cli, settings: computerSettings, isBusy: (botId) => gateway.isRunning(botId) })
  : undefined;
const containers = detected?.ok
  ? new ContainerComputers(dataDir, cli, DEFAULT_IMAGE_DIR, {
      runtime: detected.runtime,
      ...(sleep
        ? { onUse: (botId: string) => sleep.used(botId), settled: (botId: string) => sleep.settled(botId) }
        : {}),
    })
  : undefined;
const computers: ComputerManager = containers ?? new LocalFolderComputers(dataDir);
// Requests for the user's own computer, for its helper to pull (#30). A bot's workspace is the same folder either way;
// looking it up mustn't wake a sleeping container.
const workspaces = new LocalFolderComputers(dataDir);
const local = new LocalExecutor({ workspaceOf: async (botId) => (await workspaces.ensure(botId)).workspaceDir });
const computerStatus: ComputerStatus = detected?.ok
  ? { mode: "container", runtime: detected.runtime }
  : detected
    ? { mode: "folder", reason: detected.reason }
    : { mode: "folder", reason: "chosen in the gateway's settings", chosen: true };
console.log(
  computerStatus.mode === "container"
    ? `Bot computers: containers (${computerStatus.runtime})`
    : `Bot computers: plain folders (${computerStatus.reason})`,
);
const { providers, directory: modelDirectory } = providerSetup(dataDir, credentials);
const modelLists = new ModelLists(providers);
startup.step("providers");
const secretStore = secretFile ? new FileSecretStore(secretFile) : new KeychainSecretStore();
const botSecrets = new BotSecrets(secretStore);
const gateway = new Gateway(bots, store, providers, computers, botSecrets);
if (movesToConfirm.size > 0) {
  gateway.subscribeActivity((activity) => {
    for (const a of activity) {
      if (a.lastRun !== "finished" || !movesToConfirm.delete(a.botId)) continue;
      workspaceStore
        .confirmMove(a.botId)
        .catch((err: unknown) => console.warn(`Couldn't delete ${a.botId}'s old files after the move:`, err));
    }
  });
}
// Routines (#33): their webhook tokens go in the same store as bot secrets.
const routines = new RoutineStore(dataDir, secretStore);
gateway.useRoutines(routines);
// The Library (#258): what each bot made, with a copy of each item to serve.
const library = new LibraryStore(dataDir);
gateway.useLibrary(library);
// Tasks and to-dos (#259).
const tasks = new TaskStore(dataDir);
gateway.useTasks(tasks);
// Memory (#256): what bots remember across chats.
const memory = new MemoryStore(dataDir);
gateway.useMemory(memory);
// Skills (#257): reusable instructions every bot shares.
const skills = new SkillStore(dataDir);
gateway.useSkills(skills);
// Push notifications (#177): ntfy/UnifiedPush by default; APNs and FCM only once their credentials are saved.
const push = new PushNotifier(
  auth,
  [
    ntfySender,
    apnsSender({ credentials: () => secretStore.get(APNS_SECRET) }),
    fcmSender({ credentials: () => secretStore.get(FCM_SECRET) }),
  ],
  // A device is told only about bots its person can see (#285). A device with no account is local mode.
  (accountId, botId) => accountId === undefined || teamInfo(auth).seesBot(accountId, botId),
);
gateway.usePush(push);
// Members' proposed changes to team bots (#399), in gateway.db.
const proposals = new ProposalStore(join(dataDir, "gateway.db"));
// Account-level model roles and approval mode (#165).
const modelRoles = new RolesStore(dataDir);
gateway.useModelRoles(modelRoles);
// Teach a task (#261): the frames go to the bot's computer-use model; reviewed skills go into the skills store.
const teach = {
  model: (bot: Bot, signal: AbortSignal) =>
    teachModel(bot, mergeRoles(modelRoles.get().roles, bot.roles), modelDirectory, signal),
  saver: storeSkillSaver(skills, (botId) => botSecrets.all(botId, bots.get(botId)?.secretNames ?? [])),
};
const scheduler = new RoutineScheduler({
  store: routines,
  run: (routine, trigger, opts) => {
    try {
      const { done } = gateway.runRoutine(routine, trigger, opts);
      done.catch((err: unknown) => console.error(`Routine ${routine.id}'s run failed:`, err));
      return "started";
    } catch (err) {
      if (err instanceof BotBusyError) return "busy";
      throw err;
    }
  },
});
let webhookPort: number | undefined;
// On a server (#306), every sign-in comes back to the public address, which the main listener answers; locally, to
// the webhook listener's stable loopback port.
const publicCallbackBase = publicUrl ? publicUrl.replace(/\/+$/, "") : undefined;
const publicCallback = publicCallbackBase ? `${publicCallbackBase}${CALLBACK_PATH}` : undefined;
// Connected apps (#34): their secrets in the same store; sign-ins come back to the webhook listener's stable port.
const connectorStore = new ConnectorStore(dataDir, secretStore);
const hub = new ConnectorHub({
  store: connectorStore,
  callbackBase: () => publicCallbackBase ?? (webhookPort ? `http://127.0.0.1:${webhookPort}` : undefined),
  ...(process.env.npm_package_version ? { version: process.env.npm_package_version } : {}),
});
const connectors = { store: connectorStore, hub };
// Every source of connected apps (#171-#173): runs get their tools through IntegrationProvider.
const apiSources = new ApiSourceStore(dataDir, secretStore);
const catalogConnections = new CatalogConnectionStore(dataDir);
// Google with the person's own OAuth app (#289); GOOGLE_API_BASE points it at an emulator or proxy.
const ownAppStore = new OwnAppStore(dataDir, secretStore);
const oauthRedirect = () =>
  publicCallback ?? (webhookPort ? `http://127.0.0.1:${webhookPort}${CALLBACK_PATH}` : undefined);
const google = new OwnAppIntegrations(GOOGLE, {
  store: ownAppStore,
  urls: process.env.GOOGLE_API_BASE ? googleUrlsAt(process.env.GOOGLE_API_BASE) : GOOGLE_URLS,
  redirect: oauthRedirect,
});
// Microsoft (#290): an app registration's loopback redirect is registered as http://localhost (any port), so the
// browser comes back to localhost; the listener on 127.0.0.1 answers it. MICROSOFT_LOGIN_BASE and MICROSOFT_GRAPH_BASE
// point it at an emulator.
const microsoft = new OwnAppIntegrations(MICROSOFT, {
  store: ownAppStore,
  urls:
    process.env.MICROSOFT_LOGIN_BASE && process.env.MICROSOFT_GRAPH_BASE
      ? microsoftUrlsAt(process.env.MICROSOFT_LOGIN_BASE, process.env.MICROSOFT_GRAPH_BASE)
      : MICROSOFT_URLS,
  redirect: () => publicCallback ?? (webhookPort ? `http://localhost:${webhookPort}${CALLBACK_PATH}` : undefined),
});
const ownApps = [google, microsoft];
const integrations = {
  providers: integrationProviders({
    connectorStore,
    hub,
    apiSources,
    catalogConnections,
    secrets: secretStore,
    ownApps,
    // Emulators or proxies for the optional catalogs (checks of the catalog screen, #291).
    ...(process.env.COMPOSIO_API_URL ? { composioUrl: process.env.COMPOSIO_API_URL } : {}),
    ...(process.env.PIPEDREAM_API_URL ? { pipedreamUrl: process.env.PIPEDREAM_API_URL } : {}),
  }),
  apiSources,
  catalogConnections,
  ownAppStore,
  secrets: secretStore,
};
gateway.useConnectors(new IntegrationRuns([...integrations.providers.values()]));
const webhooks = createWebhookServer({ routines, gateway, connectors, ownApps });
// The vault (#35): its secrets in the same store as bot secrets.
const vault = new VaultStore(dataDir, secretStore);
gateway.useVault(vault);
// Mailboxes (#280): in gateway.db, passwords in the same secret store. Gmail uses a Google connection with the mail
// group (#289) through the one `google` provider, so its tokens refresh in one place; Outlook its connector's token.
const googleMail = (id: string) => google.connections("mail").some((c) => c.id === id);
const mail: MailDeps = {
  store: new MailboxStore(join(dataDir, "gateway.db"), secretStore),
  tokens: async (connectorId, signal) => {
    if (!googleMail(connectorId)) return tokenFrom(connectorStore.oauth(connectorId, "tokens"));
    try {
      return await google.accessToken(connectorId, signal);
    } catch (err) {
      if (signal.aborted) throw err;
      throw new MailError("signin", "The Google account's sign-in has expired. Sign in again in Connected apps.");
    }
  },
  // A mailbox reads mail through its owner's own connection only (#285). Google connections are a gateway setting,
  // so they're the team owner's (mailbox key "owner"); a connected app is its person's.
  hasConnector: (id, ownerId) => {
    const c = connectorStore.get(id);
    if (ownerId === "owner")
      return googleMail(id) || (c !== undefined && owns(dataOwner(undefined, auth.unrecordedOwnerId()), c.personId));
    return c?.personId === ownerId;
  },
  // Whether a connection may send, for email bridge replies (#385, FR-MAIL-6).
  grantedScopes: (id) => {
    if (googleMail(id)) return google.grantedScopes(id);
    const saved = connectorStore.oauth(id, "tokens");
    const scope = typeof saved === "object" && saved !== null ? (saved as { scope?: unknown }).scope : undefined;
    return typeof scope === "string" && scope ? scope.split(/\s+/) : undefined;
  },
  gmailBase: (process.env.GOOGLE_API_BASE ? googleUrlsAt(process.env.GOOGLE_API_BASE) : GOOGLE_URLS).api.replace(
    /\/+$/,
    "",
  ),
};
// Email triggers (#281): a watcher per mailbox in use starts the routines that name it. On a team (#285) a routine
// runs as its owner and reads only that person's mailboxes; the routes check a new trigger's mailbox is the caller's.
const team = teamInfo(auth);
const mailboxesOf = (personId: string | undefined) => mailboxKey(dataOwner(personId, auth.unrecordedOwnerId()));
routines.useMailboxes((id) => mail.store.byId(id) !== undefined);
gateway.useRoutines(routines, (personId) => mail.store.list(mailboxesOf(personId)));
const emailWatcher = new EmailWatcher({
  routines,
  mail,
  log: new EmailLog(join(dataDir, "gateway.db")),
  ownerKey: (routine) => mailboxesOf(team.routineOwner(routine.id, routine.botId)),
  run: (routine, opts) => {
    try {
      const { done } = gateway.runRoutine(routine, "email", opts);
      done.catch((err: unknown) => console.error(`Routine ${routine.id}'s run failed:`, err));
      return "started";
    } catch (err) {
      if (err instanceof BotBusyError) return "busy";
      throw err;
    }
  },
});
// Teams (#285): whose memory, vault and apps a run uses, and who routines run as.
gateway.useTeam(team);
// Group chats (#37).
gateway.useRooms(new RoomStore(dataDir));
// Messaging bridges (#318): an app without an adapter here (#352-#354 add more) shows its bridges as unavailable.
const bridgeStore = new BridgeStore(dataDir, secretStore);
const bridges = new BridgeManager({
  store: bridgeStore,
  factories: [
    slackFactory(),
    telegramFactory(),
    discordFactory(),
    teamsFactory({ publicUrl }),
    matrixFactory(),
    whatsappFactory({ publicUrl }),
    signalFactory(),
    // Email (#384): a bot's address in one of its owner's mailboxes (#280).
    emailFactory({ mail, ownerKey: (ownerId) => mailboxesOf(ownerId ?? undefined) }),
  ],
  publicUrl,
  // A claim by someone who has left the team counts for nothing (#319).
  isMember: (accountId) => auth.account(accountId) !== undefined,
  sink: gatewaySink({
    bots: () => bots.list(),
    seesBot: (personId, botId) => personId === undefined || team.seesBot(personId, botId),
    sendMessage: (botId, text, threadId, authorId, extra) =>
      gateway
        .sendMessage(botId, text, undefined, threadId, [], authorId, extra)
        .then(({ entry, done }) => ({ runId: entry.runId ?? "", entryId: entry.id, done })),
    // Each email thread gets its own thread in the bot's chat (#384).
    linkThread: (bridgeId, chatId, botId, threadId, chatName) => {
      bridgeStore.link(bridgeId, { chatId, botId, threadId, ...(chatName ? { chatName } : {}) });
    },
    // Replies stream back from the transcript (#320), and may send files the bot wrote.
    subscribe: (botId, listener) => store.subscribe(botId, listener),
    workspaceFile: async (botId, path) => workspaceFileIn((await workspaces.ensure(botId)).workspaceDir, path),
    // Approval cards answered in the chat (#321): only by whoever may answer that run, through the same answer.
    mayAnswer: (personId, botId, entryId) => {
      const runId = store.get(botId, entryId)?.runId;
      const who = personId === undefined ? undefined : auth.account(personId);
      return mayAnswerRun({
        accounts: auth.hasAccount(),
        personId: who?.id,
        starter: runId ? gateway.runStarter(runId) : undefined,
        role: who?.role,
        botShared: new TeamAccess({ kind: "local" }, auth).sharing("bot", botId).visibility === "team",
      });
    },
    answerApproval: (botId, entryId, decision) => gateway.answerApproval(botId, entryId, decision),
    // Answers in the chat after a restart (#345): the card's ids are saved, its state read from the transcript.
    approval: (botId, entryId) => {
      const body = store.get(botId, entryId)?.body;
      return body?.kind === "approval" ? body : undefined;
    },
    cardsFile: join(dataDir, "bridge-cards.json"),
  }),
});
bridges.startAll();
// A run resumed after a restart streams back to the chat its message came from (#372).
gateway.subscribeResumes((run) => bridges.followResumed(run));
// Bots' tools for the user's own computer go through its rules and the user's cards (#31, #112).
gateway.useLocal(new LocalGate(local));
const allowedOrigins = (process.env.GATEWAY_ALLOWED_ORIGINS ?? "")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);
// The screen gateway (#167): live views and Take control go through it, by capability, to the containers' desktops.
// Voice (#36): local speech engines by default; the hosted one only once its key is saved.
const voiceSettings = new VoiceSettingsStore(dataDir);
const voice = {
  settings: voiceSettings,
  secrets: secretStore,
  providers: new Map<SpeechProviderId, SpeechProvider>([
    [
      "local",
      localSpeech({ whisperUrl: () => voiceSettings.get().whisperUrl, piperUrl: () => voiceSettings.get().piperUrl }),
    ],
    ["openai", openAISpeech({ key: () => secretStore.get(OPENAI_VOICE_SECRET) })],
  ]),
};
const leases = new ControlLeases();
// A container bot's runs get its screen and browser (#167, #169); Take control pauses the bot's actions.
const docker = containers ? new DockerSandboxProvider(containers, cli) : undefined;
// Where each bot's computer runs (#170): Docker or Podman when found, this computer's folder, or a cloud sandbox whose
// key is read from the secret store at call time.
const sandboxIds = new SandboxIds(dataDir);
const sandboxKey = (v: SandboxVendor) => () => secretStore.get(sandboxKeyAccount(v));
const sandboxes = new SandboxRegistry({
  dataDir,
  store: workspaceStore,
  secrets: secretStore,
  // An E2B bot's runs get its screen and browser (#170), its desktop started on first use.
  computerFor: (provider, h) =>
    desktopTools(provider, h, leases, async (signal) => {
      await provider.desktop?.liveSession(h, signal);
    }),
  providers: [
    ...(docker ? [docker] : []),
    new LocalSandboxProvider(workspaceStore),
    new RemoteSandboxProvider(new BoatBackend({ apiKey: sandboxKey("boat") }), sandboxIds),
    new RemoteSandboxProvider(new DaytonaBackend({ apiKey: sandboxKey("daytona") }), sandboxIds),
    // The desktop template the owner built (container/e2b); without one, E2B bots have no desktop.
    new RemoteSandboxProvider(
      new E2bBackend({ apiKey: sandboxKey("e2b"), template: process.env.E2B_TEMPLATE || "base" }),
      sandboxIds,
    ),
  ],
});
gateway.useSandboxes(sandboxes);
if (docker) {
  gateway.useComputerTools((botId, sandbox, workspaceDir) =>
    desktopTools(docker, { botId, provider: docker.id, home: sandbox.home, workspaceDir, ref: sandbox }, leases),
  );
}
// A container bot's screen is its container's; an E2B bot's is reached through E2B's token-protected host (#170).
const screen = {
  leases,
  gateway: new ScreenGateway({
    leases,
    desktopOf: async (botId, signal) => {
      const cloud = await sandboxes.cloudDesktop(botId, signal);
      if (cloud) return cloud;
      if (!containers || sandboxes.choiceOf(botId) === "local") throw new Error("This bot's computer has no screen.");
      return containers.desktop(botId, signal);
    },
  }),
};
const server = createHttpServer({
  screen,
  gateway,
  bots,
  store,
  providers,
  credentials,
  modelLists,
  computerStatus,
  computers,
  computerSettings,
  gatewaySettings,
  modelRoles,
  local,
  tasks,
  routines,
  library,
  memory: {
    store: memory,
    secrets: (botId: string) => botSecrets.all(botId, bots.get(botId)?.secretNames ?? []),
  },
  skills,
  connectors,
  integrations,
  vault,
  mail,
  bridges: { manager: bridges, store: bridgeStore },
  webhookBase: () => (webhookPort ? `http://127.0.0.1:${webhookPort}` : undefined),
  token,
  ...(webDir ? { webDir } : {}),
  auth,
  proposals,
  // The proposer hears that their change to a team bot was decided (#399).
  onProposalDecided: (p) => push.notify({ event: "proposal", botId: p.botId, proposalId: p.id }, p.by),
  pushSecrets: secretStore,
  voice,
  teach,
  sandboxes,
  ...(publicUrl ? { publicUrl } : {}),
  oauthApps: ownApps,
  // A background gateway has no IPC channel: the app asks over HTTP, with its launch token (issue 161).
  onShutdown: () => shutdown("asked by the app over HTTP"),
  allowedOrigins,
});

if (!credentials.key("claude")) {
  console.warn(
    "No Claude API key: Claude bots will fail. Add one in Settings (PUT /providers/claude/key), set ANTHROPIC_API_KEY in server/.env, or switch the bot to another provider.",
  );
}

// Localhost unless GATEWAY_HOST says otherwise, and then only with a token (checked above): agents run commands here.
server.listen(port, host, () => {
  startup.step("listen");
  const web = webDir ? `, web app: ${webDir}` : "";
  console.log(`SmartyPrompts gateway on http://${host}:${port} (data: ${dataDir}${web})`);
  // Started to outlive the app window (issue 161): say where this gateway is, so the next app start adopts it.
  if (lockFile && token) {
    try {
      writeLock(lockFile, {
        pid: process.pid,
        port,
        token,
        startedAt: new Date().toISOString(),
        version: process.env.GATEWAY_VERSION ?? process.env.npm_package_version ?? "",
      });
    } catch (err) {
      console.error(`Couldn't write the gateway lock ${lockFile}; the app won't find this gateway again.`, err);
    }
  }
  // The CLI providers take seconds to list their models; have the lists ready before the picker opens.
  modelLists.warm(["codex", "cursor"]);
  sleep?.start();
  local.start();
  // Everything a run uses is set up by now (providers, sandboxes, bridges): pick up the runs a restart cut off.
  if (gatewaySettings.get().resumeAfterRestart) {
    gateway
      .resumeLeftovers()
      .catch((err: unknown) => console.error("Couldn't resume the runs a restart cut off:", err));
  } else {
    // Off: cards of cut-off runs expire as they did before Phase 12 (#370).
    gateway.expireOrphans(0);
  }
  // Cards of cut-off runs wait a week for an answer (#370).
  orphanTimer = setInterval(() => gateway.expireOrphans(), 60 * 60_000);
  orphanTimer.unref();
  // Routines start once their webhooks listen (or can't): a run they start may be one a webhook would also start.
  listenForWebhooks(webhooks, routines)
    .then((p) => {
      webhookPort = p;
    })
    .catch((err: unknown) => console.error("Routine webhooks are off:", err))
    .finally(() => {
      // Quitting meanwhile: nothing starts, and a listener that came up after the close goes.
      if (shuttingDown) webhooks.close();
      else {
        scheduler.start();
        emailWatcher.start();
      }
    });
});

// Stop cleanly: interrupted runs are recorded as interrupted, and no transcript write is cut off. The desktop app
// asks over its IPC channel, because on Windows a kill is immediate and can't be caught.
const SHUTDOWN_GRACE_MS = 5000;
let shuttingDown = false;
let orphanTimer: ReturnType<typeof setInterval> | undefined;
function shutdown(reason: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Shutting down (${reason})`);
  // Nothing new starts: no routine, no webhook.
  scheduler.stop();
  clearInterval(orphanTimer);
  // Mailbox connections close at once.
  void emailWatcher.stop();
  webhooks.close();
  webhooks.closeAllConnections();
  void bridges.stopAll();
  for (const p of ownApps) p.stopDeviceSignIns();
  server.close();
  server.closeAllConnections();
  const forced = setTimeout(() => {
    console.error("Runs didn't stop in time; exiting anyway.");
    endAllNow();
    process.exit(1);
  }, SHUTDOWN_GRACE_MS);
  sleep?.stop();
  local.stop();
  void gateway.shutdown().then(async () => {
    // Connected apps' servers (commands this gateway started) go with it.
    await hub.closeAll().catch((err: unknown) => console.warn("Couldn't stop the connected apps", err));
    // Containers keep running between runs; they're stopped with the gateway (a few seconds at most), and started
    // again on the next run. The forced exit stays armed meanwhile.
    await containers?.stopAll().catch((err: unknown) => console.warn("Couldn't stop the bot containers", err));
    clearTimeout(forced);
    // Agent CLIs still closing would outlive the gateway (Windows doesn't end children with their parent).
    endAllNow();
    process.exit(0);
  });
}
// However it ends, a lock this gateway wrote goes with it (removeLock leaves a newer gateway's alone).
process.on("exit", () => {
  if (lockFile) removeLock(lockFile);
});
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("message", (message: unknown) => {
  if (typeof message === "object" && message !== null && "type" in message && message.type === "shutdown") {
    shutdown("asked by the app");
  }
});
// Started by the app, which has gone away without asking (crashed or killed): don't linger.
process.on("disconnect", () => shutdown("the app went away"));
