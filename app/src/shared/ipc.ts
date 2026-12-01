// The contract between the renderer and the main process: call names with their argument and result types,
// stream events, and the checks main runs on everything the renderer sends.
import type { BotPatch, ProviderTest, UsageReport } from "../../../packages/client/src/gateway-client.ts";
import type { StreamState } from "../../../packages/client/src/subscribe.ts";
import { isLocalAction } from "../../../server/src/local/rules.ts";
import type { SearchResult } from "../../../server/src/search.ts";
import {
  type ApprovalDecision,
  type BotActivity,
  type BotComputerStatus,
  type CardAnswerIn,
  type CardKind,
  type CatalogEntry,
  type ComputerSettings,
  type ComputerStatus,
  type ConnectorChange,
  type Feedback,
  isAvatarColor,
  isAvatarShape,
  isCardKind,
  isProviderId,
  type LocalCardInput,
  type LocalExecution,
  type LocalGrants,
  type LocalStatus,
  type NewBot,
  type NewConnector,
  type NewRoom,
  type NewRoutine,
  type ProviderId,
  type ProviderSummary,
  type PublicBot,
  type PublicConnector,
  type PublicRoom,
  type PublicRoutine,
  type RoomChange,
  type RoutineChange,
  SLEEP_CHOICES,
  TOOL_PERMISSIONS,
  type TranscriptEntry,
  VAULT_KINDS,
  type VaultDetails,
  type VaultInput,
  type VaultItem,
} from "../../../server/src/types.ts";
import type { AppSettings } from "./settings.ts";
import type { UpdateStatus } from "./updates.ts";

export type { AppSettings } from "./settings.ts";

export const CHANNELS = {
  call: "gateway:call",
  connection: "gateway:connection",
  streamOpen: "stream:open",
  streamClose: "stream:close",
  streamEvent: "stream:event",
  ready: "app:ready",
  /** The running app's version (#129). */
  version: "app:version",
  settingsGet: "settings:get",
  settingsSet: "settings:set",
  /** main → renderer: the settings changed (in any window). */
  settingsChanged: "settings:changed",
  /** main → renderer: the menu (or the update notice, with "updates") asked to open Settings. */
  settingsOpen: "settings:open",
  /** Updates (#134): the status, a check, and installing (or opening the release page). */
  updatesGet: "updates:get",
  updatesCheck: "updates:check",
  updatesInstall: "updates:install",
  /** main → renderer: the update status changed. */
  updatesStatus: "updates:status",
  /** main → renderer: the window went into full screen (true) or out of it. */
  fullScreen: "window:full-screen",
} as const;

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
  /** Routines (#33): one bot's, or every bot's without an id. */
  listRoutines: { args: [botId?: string]; result: PublicRoutine[] };
  createRoutine: { args: [botId: string, input: NewRoutine]; result: PublicRoutine };
  updateRoutine: { args: [botId: string, routineId: string, change: RoutineChange]; result: PublicRoutine };
  deleteRoutine: { args: [botId: string, routineId: string]; result: undefined };
  runRoutine: { args: [botId: string, routineId: string]; result: undefined };
  /** The live view is open: the computer isn't idle. */
  touchBotComputer: { args: [botId: string]; result: undefined };
  /** How long an idle computer waits before it sleeps. */
  computerSettings: { args: []; result: ComputerSettings };
  setComputerSettings: { args: [settings: ComputerSettings]; result: ComputerSettings };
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

/** One checked call, with the name and arguments tied together. */
export type Call = { [K in CallName]: { name: K; args: Calls[K]["args"] } }[CallName];

/** Errors cross IPC as data: Electron would otherwise flatten them into "Error invoking remote method…". */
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

/** A stream to open: one bot's transcript, or every bot's activity. */
export type StreamOpen = { id: string } /** `room`: the id is a group chat's (issue 37). */ & (
  | { topic: "transcript"; botId: string; since: number; room?: true }
  | { topic: "activity" }
);

export type ConnectionInfo = { ok: true; url: string; spawned: boolean } | { ok: false; error: string };

/** What the preload puts on `window.desktop`. */
export interface DesktopApi {
  call<K extends CallName>(name: K, ...args: Calls[K]["args"]): Promise<CallResult<Calls[K]["result"]>>;
  connection(): Promise<ConnectionInfo>;
  /** The running app's version, as in package.json ("0.1.0-rc.2"). */
  version(): Promise<string>;
  /** Streams a bot's transcript from after `since`. Returns a function that stops it. */
  subscribe(botId: string, since: number, onEvent: (event: StreamEvent) => void): () => void;
  /** Streams a group chat's entries (issue 37), as subscribe does a bot's. */
  subscribeRoom(roomId: string, since: number, onEvent: (event: StreamEvent) => void): () => void;
  /** Streams which bots are running: a snapshot now and on every change. Returns a function that stops it. */
  activity(onEvent: (event: StreamEvent) => void): () => void;
  /** The renderer is up and listed the bots; the smoke test waits for this. */
  ready(botCount: number): void;
  settings: {
    get(): Promise<AppSettings>;
    /** Saves a change and returns the full settings; rejects if the change isn't valid. */
    set(patch: Partial<AppSettings>): Promise<AppSettings>;
    onChange(listener: (settings: AppSettings) => void): () => void;
    /** The menu's Settings… item, or the update notice (page "updates"). */
    onOpen(listener: (page?: "updates") => void): () => void;
  };
  updates: {
    get(): Promise<UpdateStatus>;
    /** Runs a check; its progress comes through onStatus. */
    check(): Promise<void>;
    /** Restarts to install a downloaded update, or opens the release page on macOS. */
    /** False when there's no update to install any more. */
    install(): Promise<boolean>;
    onStatus(listener: (status: UpdateStatus) => void): () => void;
  };
  /** The window going into full screen or out of it. Returns a function that stops listening. */
  onFullScreen(listener: (fullScreen: boolean) => void): () => void;
}

const isString = (v: unknown): v is string => typeof v === "string";
const isBoolean = (v: unknown): v is boolean => typeof v === "boolean";
const isId = (v: unknown): v is string => isString(v) && v.length > 0 && v.length <= 200;
/** Text up to `max` characters; the gateway checks what it says. */
const isText =
  (max: number) =>
  (v: unknown): v is string =>
    isString(v) && v.length <= max;

/** Names to text, a few dozen at most; the gateway checks the names. */
const isTextMap = (v: unknown): v is Record<string, string> =>
  typeof v === "object" &&
  v !== null &&
  !Array.isArray(v) &&
  Object.keys(v).length <= 50 &&
  Object.entries(v).every(([k, x]) => k.length <= 64 && isText(10_000)(x));

const isBots = (v: unknown): v is "all" | string[] =>
  v === "all" || (Array.isArray(v) && v.length <= 500 && v.every(isId));

function isNewConnector(v: unknown): v is NewConnector {
  if (typeof v !== "object" || v === null) return false;
  const r = v as Record<string, unknown>;
  const t = r.transport as Record<string, unknown> | undefined;
  const transport =
    typeof t === "object" &&
    t !== null &&
    ((t.kind === "command" &&
      isText(1000)(t.command) &&
      (t.args === undefined || (Array.isArray(t.args) && t.args.length <= 100 && t.args.every(isText(2000))))) ||
      (t.kind === "url" && isText(2000)(t.url)));
  return (
    isText(200)(r.name) &&
    transport &&
    optional(isText(64))(r.catalogId) &&
    optional(isTextMap)(r.env) &&
    optional(isTextMap)(r.headers) &&
    optional(isBots)(r.bots) &&
    Object.keys(r).every((k) => ["name", "catalogId", "transport", "env", "headers", "bots"].includes(k))
  );
}

function isConnectorChange(v: unknown): v is ConnectorChange {
  if (typeof v !== "object" || v === null) return false;
  const r = v as Record<string, unknown>;
  const p = r.permissions;
  const permissions =
    p === undefined ||
    (typeof p === "object" &&
      p !== null &&
      !Array.isArray(p) &&
      Object.keys(p).length <= 500 &&
      Object.values(p).every((x) => x === null || (TOOL_PERMISSIONS as readonly unknown[]).includes(x)));
  return (
    optional(isText(200))(r.name) &&
    optional(isBoolean)(r.enabled) &&
    optional(isBots)(r.bots) &&
    permissions &&
    optional(isTextMap)(r.env) &&
    optional(isTextMap)(r.headers) &&
    Object.keys(r).every((k) => ["name", "enabled", "bots", "permissions", "env", "headers"].includes(k))
  );
}

const VAULT_TEXT: Record<string, number> = {
  title: 200,
  username: 200,
  password: 1000,
  notes: 5000,
  holder: 200,
  number: 40,
  cvc: 8,
  name: 200,
  email: 200,
  phone: 60,
};
const ADDRESS_KEYS = ["line1", "line2", "city", "region", "postalCode", "country"];

const isAddress = (v: unknown): boolean =>
  typeof v === "object" &&
  v !== null &&
  !Array.isArray(v) &&
  Object.entries(v).every(([k, x]) => ADDRESS_KEYS.includes(k) && isText(200)(x));

/** A vault item's shape (#35); the gateway checks the values. */
function isVaultInput(v: unknown): v is VaultInput {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  return (
    (VAULT_KINDS as readonly unknown[]).includes(r.kind) &&
    typeof r.title === "string" &&
    Object.entries(r).every(([k, x]) => {
      if (k === "kind") return true;
      if (k in VAULT_TEXT) return typeof x === "string" && x.length <= (VAULT_TEXT[k] ?? 0);
      if (k === "expMonth" || k === "expYear") return typeof x === "number" && Number.isInteger(x);
      if (k === "sites") return Array.isArray(x) && x.length <= 50 && x.every(isText(500));
      if (k === "grants") return Array.isArray(x) && x.length <= 500 && x.every(isId);
      if (k === "billing" || k === "address") return isAddress(x);
      return false;
    })
  );
}

/** A room's fields (issue 37); the gateway checks the values. */
function isRoomFields(v: unknown, isNew: boolean): boolean {
  if (!isRecord(v)) return false;
  const bots = (x: unknown) => Array.isArray(x) && x.length <= 50 && x.every(isId);
  return (
    (isNew ? isText(200)(v.name) : optional(isText(200))(v.name)) &&
    (isNew ? bots(v.botIds) : v.botIds === undefined || bots(v.botIds)) &&
    optional(isId)(v.leadId) &&
    Object.keys(v).every((k) => ["name", "botIds", "leadId"].includes(k))
  );
}

/** A sign-in page main may open in the browser: https, or http on this computer (a test server). */
export function isSignInUrl(url: string): boolean {
  try {
    const u = new URL(url);
    const local = u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]";
    return u.protocol === "https:" || (u.protocol === "http:" && local);
  } catch {
    return false;
  }
}

function isNewRoutine(v: unknown): v is NewRoutine {
  if (typeof v !== "object" || v === null) return false;
  const r = v as Record<string, unknown>;
  return (
    isText(200)(r.name) &&
    isText(10_000)(r.prompt) &&
    optional(isText(200))(r.schedule) &&
    optional(isBoolean)(r.webhook) &&
    Object.keys(r).every((k) => ["name", "prompt", "schedule", "webhook"].includes(k))
  );
}

function isRoutineChange(v: unknown): v is RoutineChange {
  if (typeof v !== "object" || v === null) return false;
  const r = v as Record<string, unknown>;
  return (
    optional(isText(200))(r.name) &&
    optional(isText(10_000))(r.prompt) &&
    (r.schedule === undefined || r.schedule === null || isText(200)(r.schedule)) &&
    optional(isBoolean)(r.webhook) &&
    optional(isBoolean)(r.paused) &&
    Object.keys(r).every((k) => ["name", "prompt", "schedule", "webhook", "paused"].includes(k))
  );
}
/** Same limits as the gateway's: 1 to 100 characters. */
const isNonce = (v: unknown): v is string => isString(v) && v.length > 0 && v.length <= 100;
const isCursor = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= -1;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const optional =
  <T>(check: (v: unknown) => v is T) =>
  (v: unknown): v is T | undefined =>
    v === undefined || check(v);

const isAvatar = (v: unknown): v is NonNullable<NewBot["avatar"]> =>
  isRecord(v) &&
  Object.keys(v).every((k) => k === "shape" || k === "color") &&
  isAvatarShape(v.shape) &&
  isAvatarColor(v.color);

function isNewBot(v: unknown): v is NewBot {
  if (!isRecord(v)) return false;
  return (
    Object.keys(v).every((k) => k === "name" || k === "avatar") &&
    isString(v.name) &&
    v.name.trim() !== "" &&
    v.name.length <= 200 &&
    optional(isAvatar)(v.avatar)
  );
}

function isPatch(v: unknown): v is BotPatch {
  if (!isRecord(v)) return false;
  const known = new Set(["name", "provider", "model", "baseUrl", "pinned", "hidden", "avatar", "main"]);
  return (
    Object.keys(v).every((k) => known.has(k)) &&
    optional(isAvatar)(v.avatar) &&
    (v.main === undefined || v.main === true) &&
    optional(isString)(v.name) &&
    optional(isProviderId)(v.provider) &&
    optional(isString)(v.model) &&
    optional(isString)(v.baseUrl) &&
    optional(isBoolean)(v.pinned) &&
    optional(isBoolean)(v.hidden)
  );
}

const isCardKinds = (v: unknown): v is CardKind[] => Array.isArray(v) && v.length <= 10 && v.every(isCardKind);

/** A card answer's shape and size; the gateway checks it against its card. A secret's value passes through unlogged. */
function isCardAnswer(v: unknown): v is CardAnswerIn {
  if (!isRecord(v)) return false;
  if (v.kind === "widget") return isString(v.value) && v.value.length <= 200;
  if (v.kind === "secret") return v.declined === true || (isString(v.value) && v.value.length <= 10_000);
  if (v.kind !== "form" || !isRecord(v.values)) return false;
  const entries = Object.entries(v.values);
  return (
    entries.length <= 20 &&
    entries.every(([k, x]) => k.length <= 40 && (isBoolean(x) || (isString(x) && x.length <= 10_000)))
  );
}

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

function isDecision(v: unknown): v is ApprovalDecision {
  if (!isRecord(v)) return false;
  return v.allow === true || (v.allow === false && isString(v.reason));
}

/** Argument checks per call. Arity is exact, so extra arguments are refused too. */
const ARGS: { [K in CallName]: (a: unknown[]) => a is Calls[K]["args"] } = {
  listBots: (a): a is [] => a.length === 0,
  createBot: (a): a is [NewBot] => a.length === 1 && isNewBot(a[0]),
  updateBot: (a): a is [string, BotPatch] => a.length === 2 && isId(a[0]) && isPatch(a[1]),
  deleteBot: (a): a is [string] => a.length === 1 && isId(a[0]),
  transcript: (a): a is [string, number] => a.length === 2 && isId(a[0]) && isCursor(a[1]),
  sendMessage: (a): a is [string, string, string?, string?, CardKind[]?] =>
    a.length >= 2 &&
    a.length <= 5 &&
    isId(a[0]) &&
    isString(a[1]) &&
    a[1].trim() !== "" &&
    optional(isNonce)(a[2]) &&
    optional(isId)(a[3]) &&
    optional(isCardKinds)(a[4]),
  // The gateway checks the answer against its card; here only its shape and size.
  answerCard: (a): a is [string, string, CardAnswerIn] =>
    a.length === 3 && isId(a[0]) && isId(a[1]) && isCardAnswer(a[2]),
  interrupt: (a): a is [string] => a.length === 1 && isId(a[0]),
  startFresh: (a): a is [string] => a.length === 1 && isId(a[0]),
  rollBack: (a): a is [string, string] => a.length === 2 && isId(a[0]) && isId(a[1]),
  resumeRun: (a): a is [string, string, CardKind[]?] =>
    (a.length === 2 || a.length === 3) && isId(a[0]) && isId(a[1]) && optional(isCardKinds)(a[2]),
  react: (a): a is [string, string, string, boolean] =>
    a.length === 4 && isId(a[0]) && isId(a[1]) && isString(a[2]) && a[2].length <= 16 && isBoolean(a[3]),
  rate: (a): a is [string, string, Feedback | null] =>
    a.length === 3 && isId(a[0]) && isId(a[1]) && (a[2] === "up" || a[2] === "down" || a[2] === null),
  answerApproval: (a): a is [string, string, ApprovalDecision] =>
    a.length === 3 && isId(a[0]) && isId(a[1]) && isDecision(a[2]),
  answerChoice: (a): a is [string, string, string] =>
    a.length === 3 && isId(a[0]) && isId(a[1]) && isString(a[2]) && a[2].length <= 1000,
  listProviders: (a): a is [] => a.length === 0,
  search: (a): a is [string] => a.length === 1 && isString(a[0]) && a[0].length <= 200,
  usage: (a): a is [number] => a.length === 1 && (a[0] === 7 || a[0] === 30 || a[0] === 90),
  computerStatus: (a): a is [] => a.length === 0,
  botComputer: (a): a is [string] => a.length === 1 && isString(a[0]) && a[0] !== "",
  listConnectors: (a): a is [] => a.length === 0,
  connectorCatalog: (a): a is [] => a.length === 0,
  addConnector: (a): a is [NewConnector] => a.length === 1 && isNewConnector(a[0]),
  updateConnector: (a): a is [string, ConnectorChange] => a.length === 2 && isId(a[0]) && isConnectorChange(a[1]),
  removeConnector: (a): a is [string] => a.length === 1 && isId(a[0]),
  refreshConnector: (a): a is [string] => a.length === 1 && isId(a[0]),
  signInConnector: (a): a is [string] => a.length === 1 && isId(a[0]),
  signOutConnector: (a): a is [string] => a.length === 1 && isId(a[0]),
  listRooms: (a): a is [] => a.length === 0,
  createRoom: (a): a is [NewRoom] => a.length === 1 && isRoomFields(a[0], true),
  updateRoom: (a): a is [string, RoomChange] => a.length === 2 && isId(a[0]) && isRoomFields(a[1], false),
  deleteRoom: (a): a is [string] => a.length === 1 && isId(a[0]),
  sendRoomMessage: (a): a is [string, string, string, CardKind[]] =>
    a.length === 4 &&
    isId(a[0]) &&
    isText(100_000)(a[1]) &&
    isText(100)(a[2]) &&
    Array.isArray(a[3]) &&
    a[3].every(isCardKind),
  interruptRoom: (a): a is [string] => a.length === 1 && isId(a[0]),
  answerRoomApproval: (a): a is [string, string, ApprovalDecision] =>
    a.length === 3 && isId(a[0]) && isId(a[1]) && isDecision(a[2]),
  answerRoomChoice: (a): a is [string, string, string] =>
    a.length === 3 && isId(a[0]) && isId(a[1]) && isText(10_000)(a[2]),
  answerRoomCard: (a): a is [string, string, CardAnswerIn] =>
    a.length === 3 && isId(a[0]) && isId(a[1]) && isCardAnswer(a[2]),
  listVault: (a): a is [] => a.length === 0,
  vaultItem: (a): a is [string] => a.length === 1 && isId(a[0]),
  addVaultItem: (a): a is [VaultInput] => a.length === 1 && isVaultInput(a[0]),
  updateVaultItem: (a): a is [string, VaultInput] => a.length === 2 && isId(a[0]) && isVaultInput(a[1]),
  removeVaultItem: (a): a is [string] => a.length === 1 && isId(a[0]),
  listRoutines: (a): a is [string?] => a.length <= 1 && optional(isId)(a[0]),
  createRoutine: (a): a is [string, NewRoutine] => a.length === 2 && isId(a[0]) && isNewRoutine(a[1]),
  updateRoutine: (a): a is [string, string, RoutineChange] =>
    a.length === 3 && isId(a[0]) && isId(a[1]) && isRoutineChange(a[2]),
  deleteRoutine: (a): a is [string, string] => a.length === 2 && isId(a[0]) && isId(a[1]),
  runRoutine: (a): a is [string, string] => a.length === 2 && isId(a[0]) && isId(a[1]),
  wakeBotComputer: (a): a is [string] => a.length === 1 && isString(a[0]) && a[0] !== "",
  touchBotComputer: (a): a is [string] => a.length === 1 && isString(a[0]) && a[0] !== "",
  computerSettings: (a): a is [] => a.length === 0,
  localStatus: (a): a is [] => a.length === 0,
  localGrants: (a): a is [] => a.length === 0,
  setLocalExecution: (a): a is [LocalExecution] => a.length === 1 && (a[0] === "ask" || a[0] === "off"),
  removeLocalRule: (a): a is [string] => a.length === 1 && isId(a[0]),
  answerLocalApproval: (a): a is [string, string, ApprovalDecision, LocalCardInput, boolean] =>
    a.length === 5 && isId(a[0]) && isId(a[1]) && isDecision(a[2]) && isLocalCard(a[3]) && isBoolean(a[4]),
  answerRoomLocalApproval: (a): a is [string, string, string, ApprovalDecision, LocalCardInput, boolean] =>
    a.length === 6 &&
    isId(a[0]) &&
    isId(a[1]) &&
    isId(a[2]) &&
    isDecision(a[3]) &&
    isLocalCard(a[4]) &&
    isBoolean(a[5]),
  setComputerSettings: (a): a is [ComputerSettings] => {
    const s = a[0] as { sleepAfterMinutes?: unknown } | undefined;
    return (
      a.length === 1 &&
      typeof s === "object" &&
      s !== null &&
      (s.sleepAfterMinutes === null || (SLEEP_CHOICES as readonly unknown[]).includes(s.sleepAfterMinutes))
    );
  },
  listModels: (a): a is [ProviderId] => a.length === 1 && isProviderId(a[0]),
  testProvider: (a): a is [ProviderId, string?, boolean?] =>
    a.length >= 1 &&
    a.length <= 3 &&
    isProviderId(a[0]) &&
    optional(isString)(a[1]) &&
    (a[2] === undefined || typeof a[2] === "boolean"),
  setKey: (a): a is [ProviderId, string] => a.length === 2 && isProviderId(a[0]) && isString(a[1]) && a[1] !== "",
  deleteKey: (a): a is [ProviderId] => a.length === 1 && isProviderId(a[0]),
};

const isCallName = (v: unknown): v is CallName => isString(v) && Object.hasOwn(ARGS, v);

/** Checks a call from the renderer. Returns the call, or why it was refused. */
export function checkCall(name: unknown, args: unknown): Call | string {
  if (!isCallName(name)) return `Unknown call: ${String(name).slice(0, 50)}`;
  if (!Array.isArray(args) || !ARGS[name](args)) return `Bad arguments for ${name}`;
  return { name, args } as Call;
}

export function checkStreamOpen(v: unknown): StreamOpen | undefined {
  if (!isRecord(v) || !isId(v.id)) return undefined;
  if (v.topic === "activity") return { id: v.id, topic: "activity" };
  if (v.topic !== "transcript" || !isId(v.botId) || !isCursor(v.since)) return undefined;
  if (v.room !== undefined && v.room !== true) return undefined;
  return { id: v.id, topic: "transcript", botId: v.botId, since: v.since, ...(v.room ? { room: true as const } : {}) };
}
