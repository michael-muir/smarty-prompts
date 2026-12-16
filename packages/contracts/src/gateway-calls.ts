// The gateway calls and streams every app shell offers the UI, by name, with their argument and result types.
import { isLocalAction } from "../../../server/src/local/rules.ts";
import type { SearchResult } from "../../../server/src/search.ts";
import type {
  AccountRoles,
  BotPatch,
  ConnectStepView,
  DeviceSignInStatusView,
  DeviceSignInView,
  IntegrationApp,
  IntegrationCatalog,
  IntegrationConnection,
  IntegrationSource,
  IntegrationSources,
  PipedreamKeys,
  ProviderTest,
  SandboxList,
  SpokenAudio,
  UsageReport,
  VoiceCheck,
  VoiceLanguage,
  VoiceList,
  VoiceSettingsView,
  VoiceTurnResult,
} from "../../client/src/gateway-client.ts";
import type { StreamState } from "../../client/src/subscribe.ts";
import type {
  Account,
  ApprovalDecision,
  ApprovalMode,
  BotActivity,
  BotComputerStatus,
  BotTask,
  BridgeApp,
  CardAnswerIn,
  CardKind,
  CatalogEntry,
  ComputerSettings,
  ComputerStatus,
  ConnectorChange,
  Feedback,
  GatewaySettings,
  InviteRequest,
  LibraryItem,
  LibraryPublicLink,
  LocalCardInput,
  LocalExecution,
  LocalGrants,
  LocalStatus,
  Memory,
  MemoryChange,
  MemoryList,
  ModelRoles,
  NewBot,
  NewBridge,
  NewConnector,
  NewInvite,
  NewMailbox,
  NewRoom,
  NewRoutine,
  Proposal,
  ProviderId,
  ProviderSummary,
  PublicBot,
  PublicBridge,
  PublicConnector,
  PublicMailbox,
  PublicRoom,
  PublicRoutine,
  Role,
  RoomChange,
  RoutineChange,
  Sharing,
  Skill,
  SkillDraft,
  SkillInput,
  SkillSummary,
  TaskState,
  TeachInfo,
  TeamChange,
  TeamSettings,
  TeamView,
  TranscriptEntry,
  VaultDetails,
  VaultInput,
  VaultItem,
  Visibility,
} from "./index.ts";

const isString = (v: unknown): v is string => typeof v === "string";

/** Every gateway call the renderer may make, by name. */
export interface Calls {
  listBots: { args: []; result: PublicBot[] };
  /** Creates a bot on the main bot's model. */
  createBot: { args: [input: NewBot]; result: PublicBot };
  updateBot: { args: [botId: string, patch: BotPatch]; result: PublicBot };
  /** Deletes the bot, its transcript and its computer. */
  deleteBot: { args: [botId: string]; result: undefined };
  transcript: { args: [botId: string, since: number]; result: TranscriptEntry[] };
  /** Returns the id of the user entry the message became. With `threadId`, the message goes in that thread. */
  sendMessage: {
    args: [botId: string, text: string, clientNonce?: string, threadId?: string, cardKinds?: CardKind[]];
    result: string;
  };
  /** Answers a widget or form card. */
  answerCard: { args: [botId: string, entryId: string, answer: CardAnswerIn]; result: undefined };
  interrupt: { args: [botId: string]; result: undefined };
  /** Starts the bot's conversation over; the old one stays readable. */
  startFresh: { args: [botId: string]; result: undefined };
  /** Resumes a reply the app cut off, in the same conversation (#22). */
  resumeRun: { args: [botId: string, runId: string, cardKinds?: CardKind[]]; result: undefined };
  /** Rolls back to before one of the user's messages; returns its text. */
  rollBack: { args: [botId: string, entryId: string]; result: string };
  /** Adds or removes a reaction on a message; returns its reactions now. */
  react: { args: [botId: string, entryId: string, emoji: string, on: boolean]; result: string[] };
  /** Rates a bot message; null clears the rating. */
  rate: { args: [botId: string, entryId: string, vote: Feedback | null]; result: undefined };
  answerApproval: { args: [botId: string, entryId: string, decision: ApprovalDecision]; result: undefined };
  answerChoice: { args: [botId: string, entryId: string, answer: string]; result: undefined };
  listProviders: { args: []; result: ProviderSummary[] };
  /** Each bot's latest message, and the messages that contain the query (#23). */
  search: { args: [query: string]; result: SearchResult };
  /** Token and cost totals for the last 7, 30 or 90 days. */
  usage: { args: [days: number]; result: UsageReport };
  /** Which kind of computer bots get (#100). */
  computerStatus: { args: []; result: ComputerStatus };
  /** A bot's computer, for its panel card (#107). */
  botComputer: { args: [botId: string]; result: BotComputerStatus };
  /** Connected apps (#34). */
  listConnectors: { args: []; result: PublicConnector[] };
  connectorCatalog: { args: []; result: CatalogEntry[] };
  addConnector: { args: [input: NewConnector]; result: PublicConnector };
  updateConnector: { args: [id: string, change: ConnectorChange]; result: PublicConnector };
  removeConnector: { args: [id: string]; result: undefined };
  refreshConnector: { args: [id: string]; result: PublicConnector };
  /** Starts signing in: main opens the browser itself (an https page, or one on this computer). */
  signInConnector: { args: [id: string]; result: { opened: true } | { ready: true } };
  signOutConnector: { args: [id: string]; result: PublicConnector };
  listRooms: { args: []; result: PublicRoom[] };
  createRoom: { args: [input: NewRoom]; result: PublicRoom };
  updateRoom: { args: [id: string, change: RoomChange]; result: PublicRoom };
  deleteRoom: { args: [id: string]; result: undefined };
  sendRoomMessage: {
    args: [id: string, text: string, clientNonce: string, cardKinds: CardKind[]];
    result: string;
  };
  interruptRoom: { args: [id: string]; result: undefined };
  answerRoomApproval: { args: [id: string, entryId: string, decision: ApprovalDecision]; result: undefined };
  answerRoomChoice: { args: [id: string, entryId: string, answer: string]; result: undefined };
  answerRoomCard: { args: [id: string, entryId: string, answer: CardAnswerIn]; result: undefined };
  listVault: { args: []; result: VaultItem[] };
  vaultItem: { args: [id: string]; result: { item: VaultItem; details: VaultDetails } };
  addVaultItem: { args: [input: VaultInput]; result: VaultItem };
  updateVaultItem: { args: [id: string, input: VaultInput]; result: VaultItem };
  removeVaultItem: { args: [id: string]; result: undefined };
  /** Mailboxes routines can watch (#280, #282): adding and checking sign in first. */
  listMailboxes: { args: []; result: PublicMailbox[] };
  addMailbox: { args: [input: NewMailbox]; result: PublicMailbox };
  checkMailbox: { args: [id: string]; result: PublicMailbox };
  removeMailbox: { args: [id: string]; result: undefined };
  /** An IMAP mailbox's SMTP server for email bridge replies (#385, #387); an empty host clears it. */
  setMailboxSmtp: { args: [id: string, smtp: { smtpHost: string; smtpPort?: number }]; result: PublicMailbox };
  /** Messaging bridges (#318, #326): adding and checking ask the app first; no answer holds a token. */
  listBridges: { args: []; result: PublicBridge[] };
  addBridge: { args: [input: NewBridge]; result: PublicBridge };
  updateBridge: { args: [id: string, change: { name?: string; allow?: string[] }]; result: PublicBridge };
  /** Shares a bridge with the team, or stops (issue 339). Its owner only. */
  setBridgeShared: { args: [id: string, shared: boolean]; result: PublicBridge };
  checkBridge: { args: [id: string]; result: PublicBridge };
  removeBridge: { args: [id: string]; result: undefined };
  linkBridgeChat: {
    args: [id: string, chatId: string, link: { botId: string; threadId?: string; chatName?: string }];
    result: PublicBridge;
  };
  unlinkBridgeChat: { args: [id: string, chatId: string]; result: PublicBridge };
  /** The apps this gateway can bridge and their add form's fields (#351, #357). */
  listBridgeApps: { args: []; result: BridgeApp[] };
  /** Signal (#357): a QR code (a data: URL) to link a number from the phone, from the dialog's server settings. */
  linkSignal: { args: [config: Record<string, string>]; result: { qr: string } };
  /** Routines (#33): one bot's, or every bot's without an id. */
  listRoutines: { args: [botId?: string]; result: PublicRoutine[] };
  createRoutine: { args: [botId: string, input: NewRoutine]; result: PublicRoutine };
  updateRoutine: { args: [botId: string, routineId: string, change: RoutineChange]; result: PublicRoutine };
  deleteRoutine: { args: [botId: string, routineId: string]; result: undefined };
  runRoutine: { args: [botId: string, routineId: string]; result: undefined };
  /** A bot's Library (#258, #263): its items, pinning one, its share link, and its content to show. */
  listLibrary: { args: [botId: string]; result: LibraryItem[] };
  pinLibraryItem: { args: [botId: string, itemId: string, pinned: boolean]; result: LibraryItem };
  shareLibraryItem: { args: [botId: string, itemId: string]; result: { url: string; reachable?: boolean } };
  /** The person's switches (#274): the item may use the internet; a public link, shown once; ending it. */
  setLibraryNetwork: { args: [botId: string, itemId: string, on: boolean]; result: LibraryItem };
  makeLibraryPublic: { args: [botId: string, itemId: string]; result: LibraryPublicLink };
  revokeLibraryPublic: { args: [botId: string, itemId: string]; result: LibraryItem };
  libraryContent: { args: [botId: string, itemId: string]; result: string };
  /** A short-lived link that opens a page or app in the viewer's frame, with the gateway's sandbox CSP. */
  viewLibraryItem: { args: [botId: string, itemId: string]; result: string };
  /** A bot's tasks and to-dos (#259, #263), and marking one done (or open again, or cancelled). */
  listTasks: { args: [botId: string]; result: BotTask[] };
  setTaskState: { args: [botId: string, taskId: string, state: TaskState]; result: BotTask };
  /** Memory (#256, #262): every memory, edits, sharing, deleting, and turning it off per bot. */
  listMemories: { args: []; result: MemoryList };
  updateMemory: { args: [id: string, change: MemoryChange]; result: Memory };
  deleteMemory: { args: [id: string]; result: undefined };
  setBotMemory: { args: [botId: string, enabled: boolean]; result: undefined };
  /** The team (#283, #286): who I am (null in local mode), the people, and open invites (owners and admins). */
  team: { args: []; result: TeamView };
  createInvite: { args: []; result: NewInvite };
  /** Invites with a role and expiry (#398, #402): one per address, or one link without addresses. */
  invite: { args: [request: InviteRequest]; result: NewInvite[] };
  /** The team's name and settings (#398, #402), by the owner and admins. */
  updateTeam: { args: [change: TeamChange]; result: { name: string; settings: TeamSettings } };
  /** Hands the team to someone (#398, #402); the owner becomes an admin. */
  transferOwnership: { args: [userId: string]; result: Account };
  revokeInvite: { args: [id: string]; result: undefined };
  /** A fresh link for a pending invite (#412): the old one stops working. */
  inviteLink: { args: [id: string]; result: NewInvite };
  removePerson: { args: [id: string]; result: undefined };
  setPersonRole: { args: [id: string, role: Role]; result: Account };
  /** Team bots and proposals (#399, #402): adding a bot to the team, its proposals, and deciding them. */
  /** A bot's secret names, never values, for its owner (#412). */
  botSecretNames: { args: [botId: string]; result: string[] };
  /** `keepSecrets`: all, none, or the names to keep (#412). */
  addBotToTeam: { args: [botId: string, keepSecrets: boolean | string[]]; result: PublicBot };
  listProposals: { args: [botId: string]; result: Proposal[] };
  decideProposal: { args: [botId: string, proposalId: string, decision: "approve" | "reject"]; result: undefined };
  /** Team memory (#400, #402): promoting facts, and a team bot's facts for its owner and admins. */
  promoteMemories: { args: [botId: string, factIds: string[]]; result: Memory[] };
  teamMemories: { args: [botId: string]; result: Memory[] };
  demoteMemories: { args: [botId: string, factIds: string[]]; result: Memory[] };
  deleteTeamMemory: { args: [botId: string, factId: string]; result: undefined };
  /** Sharing (#284): a bot, or its computer, private or shared with the team. */
  setBotSharing: { args: [botId: string, visibility: Visibility]; result: Sharing };
  setComputerSharing: { args: [botId: string, visibility: Visibility]; result: Sharing };
  /** Skills (#257, #262): the shared library, read, edited and deleted. */
  listSkills: { args: []; result: SkillSummary[] };
  getSkill: { args: [slug: string]; result: Skill };
  updateSkill: { args: [slug: string, draft: SkillInput]; result: Skill };
  deleteSkill: { args: [slug: string]; result: undefined };
  /** The live view is open: the computer isn't idle. */
  touchBotComputer: { args: [botId: string]; result: undefined };
  /** How long an idle computer waits before it sleeps. */
  computerSettings: { args: []; result: ComputerSettings };
  /** Gateway-wide switches (#369): resume work after a restart. */
  gatewaySettings: { args: []; result: GatewaySettings };
  /** Connected apps from every source (#171-#173). */
  integrationSources: { args: []; result: IntegrationSources };
  integrationCatalog: { args: [query: string, category?: string]; result: IntegrationCatalog };
  integrationConnections: { args: []; result: IntegrationConnection[] };
  connectIntegration: { args: [app: IntegrationApp, account: string]; result: ConnectStepView };
  removeIntegration: { args: [provider: IntegrationSource, id: string]; result: undefined };
  signInIntegrationAgain: { args: [provider: "google" | "microsoft", id: string]; result: ConnectStepView };
  /** A device-code sign-in where the service offers one (#306). */
  startDeviceSignIn: { args: [provider: "google" | "microsoft", id: string]; result: DeviceSignInView };
  deviceSignInStatus: { args: [provider: "google" | "microsoft", id: string]; result: DeviceSignInStatusView };
  setIntegrationBots: {
    args: [provider: IntegrationSource, id: string, bots: string[] | null];
    result: string[] | null;
  };
  /** Share a connection with the team (#309). */
  setIntegrationShared: { args: [provider: IntegrationSource, id: string, shared: boolean]; result: boolean };
  /** Keys go to the gateway's secret store and never come back. */
  setComposioKey: { args: [key: string]; result: undefined };
  setPipedreamKeys: { args: [keys: PipedreamKeys]; result: undefined };
  removeIntegrationKey: { args: [which: "composio" | "pipedream"]; result: undefined };
  /** The account's model roles and approval mode (#165). */
  /** Where bots' computers run (#170). */
  sandboxes: { args: []; result: SandboxList };
  setSandboxKey: { args: [vendor: string, key: string]; result: undefined };
  removeSandboxKey: { args: [vendor: string]; result: undefined };
  botSandbox: { args: [botId: string]; result: string };
  setBotSandbox: { args: [botId: string, provider: string]; result: string };
  /** Voice (#36): the current speech provider's voices, the languages, and speech in both directions. */
  voiceSettings: { args: []; result: VoiceSettingsView };
  setVoiceSettings: {
    args: [change: { provider?: "local" | "openai"; whisperUrl?: string; piperUrl?: string }];
    result: undefined;
  };
  checkVoice: { args: [addresses: { whisperUrl?: string; piperUrl?: string }]; result: VoiceCheck };
  setVoiceKey: { args: [key: string]; result: undefined };
  removeVoiceKey: { args: []; result: undefined };
  voiceVoices: { args: []; result: VoiceList };
  voiceLanguages: { args: []; result: VoiceLanguage[] };
  transcribe: { args: [audio: Uint8Array, mimeType: string, language?: string]; result: { text: string } };
  speak: { args: [text: string, botId?: string, voice?: string, speed?: number]; result: SpokenAudio };
  /** The audio is transcribed and sent as a normal message; its entry id comes back. */
  voiceTurn: { args: [botId: string, audio: Uint8Array, mimeType: string, language?: string]; result: VoiceTurnResult };
  /** Teach a task (#261): who sees the frames, a draft from them, and saving the reviewed skill. */
  teachInfo: { args: [botId: string]; result: TeachInfo };
  teachDraft: {
    args: [botId: string, frames: Uint8Array[], mimeType: string, seconds: number, note?: string];
    result: { draft: SkillDraft; model: string };
  };
  teachSave: { args: [botId: string, skill: SkillDraft]; result: { name: string } };
  modelRoles: { args: []; result: AccountRoles };
  setModelRoles: {
    args: [change: { roles?: Partial<ModelRoles> | null; approvals?: ApprovalMode }];
    result: AccountRoles;
  };
  setComputerSettings: { args: [settings: ComputerSettings]; result: ComputerSettings };
  /** Owner and admins only on a team gateway. */
  setGatewaySettings: { args: [change: Partial<GatewaySettings>]; result: GatewaySettings };
  /** Whether this computer's helper is connected to the gateway (#31). */
  localStatus: { args: []; result: LocalStatus };
  /** The standing rules for this computer, kept on it. */
  localGrants: { args: []; result: LocalGrants };
  setLocalExecution: { args: [execution: LocalExecution]; result: LocalGrants };
  removeLocalRule: { args: [ruleId: string]; result: LocalGrants };
  /**
   * Answers a card asking to act on this computer. An allow is passed to the helper first (and, with `remember`, kept
   * as a rule), so the request it lets through finds it there.
   */
  answerLocalApproval: {
    args: [botId: string, entryId: string, decision: ApprovalDecision, card: LocalCardInput, remember: boolean];
    result: undefined;
  };
  answerRoomLocalApproval: {
    args: [
      roomId: string,
      botId: string,
      entryId: string,
      decision: ApprovalDecision,
      card: LocalCardInput,
      remember: boolean,
    ];
    result: undefined;
  };
  /** Wakes a bot's computer for the live view; its result carries the desktop's address and password. */
  wakeBotComputer: { args: [botId: string]; result: BotComputerStatus };
  listModels: { args: [provider: ProviderId]; result: string[] };
  testProvider: { args: [provider: ProviderId, baseUrl?: string, cached?: boolean]; result: ProviderTest };
  setKey: { args: [provider: ProviderId, key: string]; result: undefined };
  deleteKey: { args: [provider: ProviderId]; result: undefined };
}

export type CallName = keyof Calls;

/** Errors cross IPC as data: Electron would otherwise flatten them into "Error invoking remote methodâ€¦". */
export type CallResult<T> = { ok: true; value: T } | { ok: false; error: { message: string; status: number } };

export type StreamEvent =
  | { kind: "entry"; entry: TranscriptEntry }
  /** Every bot's activity (activity streams only). */
  | { kind: "activity"; bots: BotActivity[] }
  | { kind: "state"; state: StreamState }
  /** The connection dropped and will be retried. */
  | { kind: "error"; message: string }
  /** The stream stopped for good (closed, or refused by the gateway). */
  | { kind: "ended"; error?: string };

export type ConnectionInfo = { ok: true; url: string; spawned: boolean } | { ok: false; error: string };

/** A local approval card's input: the action and the computer it's for. */
export function isLocalCard(v: unknown): v is LocalCardInput {
  if (!v || typeof v !== "object") return false;
  const c = v as { local?: unknown; machine?: unknown };
  const m = c.machine as Record<string, unknown> | null | undefined;
  return (
    isLocalAction(c.local) &&
    !!m &&
    typeof m === "object" &&
    isString(m.name) &&
    isString(m.platform) &&
    isString(m.localRoot) &&
    m.localRoot !== ""
  );
}
