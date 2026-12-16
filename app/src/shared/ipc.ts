// The contract between the renderer and the main process: call names with their argument and result types,
// stream events, and the checks main runs on everything the renderer sends.
import type {
  BotPatch,
  IntegrationApp,
  IntegrationSource,
  PipedreamKeys,
} from "../../../packages/client/src/gateway-client.ts";
import {
  type CallName,
  type CallResult,
  type Calls,
  type ConnectionInfo,
  isLocalCard,
  type StreamEvent,
} from "../../../packages/contracts/src/gateway-calls.ts";
import type { ScreenFrames, WhereChoice } from "../../../packages/contracts/src/platform.ts";
import type { AppSettings } from "../../../packages/contracts/src/settings.ts";
import type { UpdateStatus } from "../../../packages/contracts/src/updates.ts";
import type {
  ApprovalMode,
  InviteRequest,
  MemoryChange,
  ModelRoles,
  SkillInput,
  TeamChange,
} from "../../../server/src/types.ts";
import {
  type ApprovalDecision,
  BRIDGE_KINDS,
  type CardAnswerIn,
  type CardKind,
  type ComputerSettings,
  type ConnectorChange,
  type EmailTrigger,
  type Feedback,
  type GatewaySettings,
  isAvatarColor,
  isAvatarShape,
  isCardKind,
  isProviderId,
  type LocalCardInput,
  type LocalExecution,
  type NewBot,
  type NewBridge,
  type NewConnector,
  type NewMailbox,
  type NewRoom,
  type NewRoutine,
  type ProviderId,
  type RoomChange,
  type RoutineChange,
  type SkillDraft,
  SLEEP_CHOICES,
  TASK_STATES,
  type TaskState,
  TOOL_PERMISSIONS,
  VAULT_KINDS,
  type VaultInput,
} from "../../../server/src/types.ts";

export type {
  CallName,
  CallResult,
  Calls,
  ConnectionInfo,
  StreamEvent,
} from "../../../packages/contracts/src/gateway-calls.ts";
export { isLocalCard } from "../../../packages/contracts/src/gateway-calls.ts";
export type { AppSettings } from "../../../packages/contracts/src/settings.ts";

/** A where-bots-run choice from the renderer, checked; undefined when it isn't one. */
export function checkWhereChoice(v: unknown): WhereChoice | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const c = v as Record<string, unknown>;
  const text = (x: unknown, max: number) => typeof x === "string" && x.length > 0 && x.length <= max;
  if (c.kind === "local") return { kind: "local" };
  if (c.kind === "sign-in" && text(c.url, 2000) && text(c.name, 200) && text(c.password, 1024)) {
    return { kind: "sign-in", url: String(c.url), name: String(c.name), password: String(c.password) };
  }
  if (c.kind === "code" && text(c.url, 2000) && text(c.code, 64)) {
    return { kind: "code", url: String(c.url), code: String(c.code) };
  }
  if (c.kind === "join" && text(c.url, 2000) && text(c.token, 64) && text(c.name, 200) && text(c.password, 1024)) {
    return {
      kind: "join",
      url: String(c.url),
      token: String(c.token),
      name: String(c.name),
      password: String(c.password),
    };
  }
  return undefined;
}

export const CHANNELS = {
  call: "gateway:call",
  /** renderer → main: stop the call with this id (a third argument to gateway:call). */
  callCancel: "gateway:call-cancel",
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
  /** Where the bots run (issue 161): this computer, or a server signed in to; the app restarts after. */
  whereChoose: "where:choose",
  /** Teach a task (#261): start and stop recording the screen, and delete the recording. */
  teachStart: "teach:start",
  teachStop: "teach:stop",
  teachDiscard: "teach:discard",
  /** main → renderer: the recording ended without the app asking (Stop on the indicator, the time limit). */
  teachStopped: "teach:stopped",
} as const;

/** One checked call, with the name and arguments tied together. */
export type Call = { [K in CallName]: { name: K; args: Calls[K]["args"] } }[CallName];

/** A stream to open: one bot's transcript, or every bot's activity. */
export type StreamOpen = { id: string } /** `room`: the id is a group chat's (issue 37). */ & (
  | { topic: "transcript"; botId: string; since: number; room?: true }
  | { topic: "activity" }
);

/** What the preload puts on `window.desktop`. */
export interface DesktopApi {
  call<K extends CallName>(name: K, ...args: Calls[K]["args"]): Promise<CallResult<Calls[K]["result"]>>;
  /** A call that `cancel(id)` stops; `id` is the caller's, unique while the call runs. */
  callWithId<K extends CallName>(
    id: string,
    name: K,
    ...args: Calls[K]["args"]
  ): Promise<CallResult<Calls[K]["result"]>>;
  cancelCall(id: string): void;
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
  /** Chooses where the bots run; on success the app restarts with it. */
  chooseWhere(choice: WhereChoice): Promise<{ ok: true } | { ok: false; error: string }>;
  /** Teach a task (#261): recording the screen, kept in a temp folder until discarded. */
  teach: {
    start(): Promise<void>;
    stop(): Promise<ScreenFrames>;
    discard(): Promise<void>;
    onStopped(listener: () => void): () => void;
  };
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
    optional(isEmailTrigger)(r.email) &&
    Object.keys(r).every((k) => ["name", "prompt", "schedule", "webhook", "email"].includes(k))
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
    (r.email === undefined || r.email === null || isEmailTrigger(r.email)) &&
    Object.keys(r).every((k) => ["name", "prompt", "schedule", "webhook", "paused", "email"].includes(k))
  );
}

/** A routine's email trigger (#281): the gateway checks the mailbox and the senders. */
function isEmailTrigger(v: unknown): v is EmailTrigger {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const e = v as Record<string, unknown>;
  return (
    isId(e.mailboxId) &&
    Array.isArray(e.from) &&
    e.from.length <= 20 &&
    e.from.every(isText(254)) &&
    optional(isText(200))(e.subjectContains) &&
    optional(isBoolean)(e.saveAttachments) &&
    Object.keys(e).every((k) => ["mailboxId", "from", "subjectContains", "saveAttachments"].includes(k))
  );
}

/** Secret or setting values by name (#318, #351): at most 20, short names, bounded values. */
function isNamedValues(v: unknown): v is Record<string, string> {
  return (
    typeof v === "object" &&
    v !== null &&
    !Array.isArray(v) &&
    Object.keys(v).length <= 20 &&
    Object.entries(v).every(([k, x]) => k.length > 0 && k.length <= 50 && isText(4000)(x))
  );
}

/** A new bridge (#318): one of the apps, a name, its tokens and settings by name and the allowed user ids. */
function isNewBridge(v: unknown): v is NewBridge {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const b = v as Record<string, unknown>;
  return (
    typeof b.kind === "string" &&
    (BRIDGE_KINDS as readonly string[]).includes(b.kind) &&
    isText(100)(b.name) &&
    isNamedValues(b.secrets) &&
    optional(isNamedValues)(b.config) &&
    optional(isUserIds)(b.allow) &&
    Object.keys(b).every((k) => ["kind", "name", "secrets", "config", "allow"].includes(k))
  );
}

/** A bridge's allow list: platform user ids. */
function isUserIds(v: unknown): v is string[] {
  return Array.isArray(v) && v.length <= 500 && v.every(isText(200));
}

function isBridgeChange(v: unknown): v is { name?: string; allow?: string[] } {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const c = v as Record<string, unknown>;
  return (
    optional(isText(100))(c.name) &&
    optional(isUserIds)(c.allow) &&
    Object.keys(c).every((k) => ["name", "allow"].includes(k))
  );
}

function isBridgeLinkInput(v: unknown): v is { botId: string; threadId?: string; chatName?: string } {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const l = v as Record<string, unknown>;
  return (
    isId(l.botId) &&
    optional(isId)(l.threadId) &&
    optional(isText(200))(l.chatName) &&
    Object.keys(l).every((k) => ["botId", "threadId", "chatName"].includes(k))
  );
}

/** A new mailbox (#280): IMAP with its app password, or a Gmail or Outlook connector. */
const isPort = (p: unknown): boolean => Number.isInteger(p) && (p as number) > 0 && (p as number) < 65536;

function isNewMailbox(v: unknown): v is NewMailbox {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const m = v as Record<string, unknown>;
  if (m.kind === "gmail" || m.kind === "outlook") {
    return isId(m.connectorId) && Object.keys(m).every((k) => ["kind", "connectorId"].includes(k));
  }
  return (
    m.kind === "imap" &&
    isText(254)(m.address) &&
    isText(253)(m.host) &&
    isText(1000)(m.password) &&
    optional(isText(200))(m.username) &&
    (m.port === undefined || isPort(m.port)) &&
    optional(isText(253))(m.smtpHost) &&
    (m.smtpPort === undefined || isPort(m.smtpPort)) &&
    Object.keys(m).every((k) =>
      ["kind", "address", "host", "port", "username", "password", "smtpHost", "smtpPort"].includes(k),
    )
  );
}
/** An SMTP server for a mailbox (#387): a host (empty clears it) and an optional port. */
function isSmtp(v: unknown): v is { smtpHost: string; smtpPort?: number } {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const m = v as Record<string, unknown>;
  return (
    isString(m.smtpHost) &&
    m.smtpHost.length <= 253 &&
    (m.smtpPort === undefined || isPort(m.smtpPort)) &&
    Object.keys(m).every((k) => k === "smtpHost" || k === "smtpPort")
  );
}

/** Same limits as the gateway's: 1 to 100 characters. */
const isEmail = (v: unknown): boolean => isString(v) && v.length <= 254 && v.includes("@");

/** At most 20 addresses (the gateway checks them); admin or member; 1 to 30 days. */
function isInviteRequest(v: unknown): v is InviteRequest {
  if (!isRecord(v) || !Object.keys(v).every((k) => k === "emails" || k === "role" || k === "expiresInDays"))
    return false;
  if (v.emails !== undefined && !(Array.isArray(v.emails) && v.emails.length <= 20 && v.emails.every(isEmail)))
    return false;
  if (v.role !== undefined && v.role !== "admin" && v.role !== "member") return false;
  const days = v.expiresInDays;
  return days === undefined || (Number.isInteger(days) && (days as number) >= 1 && (days as number) <= 30);
}

function isTeamChange(v: unknown): v is TeamChange {
  if (!isRecord(v)) return false;
  for (const [k, x] of Object.entries(v)) {
    if (k === "name") {
      if (!isString(x) || x.length > 200) return false;
    } else if (k === "invitesByAdminsOnly" || k === "membersEditTeamBots") {
      if (!isBoolean(x)) return false;
    } else if (k === "inviteMailboxId") {
      if (x !== null && !isId(x)) return false;
    } else return false;
  }
  return true;
}

/** A list of 1 to 200 ids. */
/** Secret names (#412): at most 200, each as the vault names them. */
const isSecretNames = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length <= 200 && v.every((n) => typeof n === "string" && /^[A-Z][A-Z0-9_]{1,63}$/.test(n));
const isIds = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.length <= 200 && v.every(isId);

const isNonce = (v: unknown): v is string => isString(v) && v.length > 0 && v.length <= 100;
const isCursor = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= -1;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** A memory edit (#262): text and sharing only; the gateway checks the text for secrets. */
const isMemoryChange = (v: unknown): v is MemoryChange =>
  isRecord(v) &&
  Object.keys(v).every((k) => k === "text" || k === "shared") &&
  optional(isText(1_000))(v.text) &&
  (v.shared === undefined || v.shared === true);

const isSkillInput = (v: unknown): v is SkillInput =>
  isRecord(v) && isText(80)(v.name) && isText(300)(v.description) && isText(50_000)(v.instructions);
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
  const known = new Set([
    "name",
    "provider",
    "model",
    "baseUrl",
    "pinned",
    "hidden",
    "avatar",
    "main",
    "roles",
    "approvals",
    "voice",
  ]);
  return (
    Object.keys(v).every((k) => known.has(k)) &&
    optional(isAvatar)(v.avatar) &&
    (v.main === undefined || v.main === true) &&
    optional(isString)(v.name) &&
    optional(isProviderId)(v.provider) &&
    optional(isString)(v.model) &&
    optional(isString)(v.baseUrl) &&
    optional(isBoolean)(v.pinned) &&
    optional(isBoolean)(v.hidden) &&
    (v.roles === undefined || v.roles === null || isRoles(v.roles)) &&
    (v.approvals === undefined || v.approvals === null || isApprovalMode(v.approvals)) &&
    (v.voice === undefined || v.voice === null || isBotVoice(v.voice))
  );
}

/** A bot's voice settings (#36): the gateway checks the values; here their shape. */
function isBotVoice(v: unknown): boolean {
  if (!isRecord(v) || !Object.keys(v).every((k) => k === "voice" || k === "speed" || k === "language")) return false;
  return (
    optional(isShortString)(v.voice) &&
    (v.speed === undefined || (typeof v.speed === "number" && v.speed >= 0.5 && v.speed <= 2)) &&
    optional(isShortString)(v.language)
  );
}

const isShortString = (v: unknown): v is string => isString(v) && v.length > 0 && v.length <= 100;
/** Audio for the gateway (#36): bytes, at most what it takes (25 MB). */
const isAudio = (v: unknown): v is Uint8Array => v instanceof Uint8Array && v.length > 0 && v.length <= 25_000_000;
const isAudioType = (v: unknown): v is string => isString(v) && /^audio\/[\w.+-]{1,40}$/.test(v);
/** A recording's frames for drafting a skill (#261): up to 16 images, 11 MB in all (16 MB as the gateway's base64). */
const isFrames = (v: unknown): v is Uint8Array[] =>
  Array.isArray(v) &&
  v.length > 0 &&
  v.length <= 16 &&
  v.every((f) => f instanceof Uint8Array && f.length > 0) &&
  v.reduce((sum: number, f: Uint8Array) => sum + f.length, 0) <= 11_000_000;
/** A reviewed skill (#261); the gateway checks it in full. */
const isSkillDraft = (v: unknown): v is SkillDraft =>
  isRecord(v) &&
  isText(64)(v.name) &&
  isText(300)(v.description) &&
  Array.isArray(v.steps) &&
  v.steps.length <= 30 &&
  v.steps.every(isText(500));
/** A local speech engine's address (#36). */
const isEngineUrl = (v: unknown): v is string => isString(v) && v.length <= 500 && /^https?:\/\/\S+$/.test(v);
const isSpeed = (v: unknown): v is number => typeof v === "number" && v >= 0.5 && v <= 2;

/** A sandbox provider's id (#170): the gateway checks it's one it has. */
const isSandboxId = (v: unknown): v is string => isString(v) && /^[a-z][a-z0-9-]{0,30}$/.test(v);
const isApprovalMode = (v: unknown): v is ApprovalMode => v === "ask" || v === "automatic";
const THINKING = ["off", "low", "medium", "high"];
const isRef = (v: unknown) =>
  isRecord(v) &&
  isProviderId(v.provider) &&
  isString(v.model) &&
  v.model.length <= 200 &&
  (v.thinking === undefined || THINKING.includes(v.thinking as string));
const isRefs = (v: unknown) => Array.isArray(v) && v.length <= 10 && v.every(isRef);
/** Model roles' shape (#165); the gateway checks the rest. */
function isRoles(v: unknown): boolean {
  if (!isRecord(v) || !Object.keys(v).every((k) => k === "main" || k === "approval" || k === "computerUse"))
    return false;
  return (
    (v.main === undefined || v.main === null || isRefs(v.main)) &&
    (v.approval === undefined || v.approval === null || isRef(v.approval)) &&
    (v.computerUse === undefined || v.computerUse === null || isRefs(v.computerUse))
  );
}

const INTEGRATION_SOURCES = ["builtin", "mcp", "openapi", "graphql", "composio", "pipedream", "google", "microsoft"];
const isIntegrationSource = (v: unknown): v is IntegrationSource => INTEGRATION_SOURCES.includes(v as string);
const isHttpText = (v: unknown, max: number) => isString(v) && v.length <= max && /^https?:\/\//.test(v);

/** An app to connect (#171-#173): the gateway checks it in full; here the shape and size. */
function isIntegrationApp(v: unknown): v is IntegrationApp {
  if (!isRecord(v)) return false;
  if (v.provider === "composio" || v.provider === "pipedream") {
    return isString(v.appId) && /^[A-Za-z0-9_.-]{1,100}$/.test(v.appId);
  }
  if (v.provider === "google" || v.provider === "microsoft") {
    return (
      isString(v.clientId) &&
      v.clientId.length <= 200 &&
      (v.clientSecret === undefined || (isString(v.clientSecret) && v.clientSecret.length <= 500)) &&
      Array.isArray(v.groups) &&
      v.groups.length <= 3 &&
      v.groups.every((g) => g === "mail" || g === "calendar" || g === "files")
    );
  }
  if (v.provider !== "openapi" && v.provider !== "graphql") return false;
  const auth = v.auth;
  return (
    isHttpText(v.url, 2000) &&
    (v.baseUrl === undefined || (v.provider === "openapi" && isHttpText(v.baseUrl, 2000))) &&
    (v.secret === undefined || (isString(v.secret) && v.secret.length <= 4000)) &&
    (auth === undefined ||
      (isRecord(auth) &&
        ["none", "bearer", "header", "query"].includes(auth.scheme as string) &&
        (auth.name === undefined || (isString(auth.name) && /^[A-Za-z0-9_-]{1,64}$/.test(auth.name)))))
  );
}

function isPipedreamKeys(v: unknown): v is PipedreamKeys {
  if (!isRecord(v)) return false;
  const text = (x: unknown) => isString(x) && x.trim() !== "" && x.length <= 500;
  return (
    text(v.clientId) &&
    text(v.clientSecret) &&
    text(v.projectId) &&
    (v.environment === "development" || v.environment === "production")
  );
}

/** A change to the account's roles (#165): the gateway checks the models; here the shape. */
function isRolesChange(v: unknown): v is { roles?: Partial<ModelRoles> | null; approvals?: ApprovalMode } {
  if (!isRecord(v) || !Object.keys(v).every((k) => k === "roles" || k === "approvals")) return false;
  return (
    (v.roles === undefined || v.roles === null || isRoles(v.roles)) &&
    (v.approvals === undefined || isApprovalMode(v.approvals))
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
  listBridges: (a): a is [] => a.length === 0,
  addBridge: (a): a is [NewBridge] => a.length === 1 && isNewBridge(a[0]),
  updateBridge: (a): a is [string, { name?: string; allow?: string[] }] =>
    a.length === 2 && isId(a[0]) && isBridgeChange(a[1]),
  setBridgeShared: (a): a is [string, boolean] => a.length === 2 && isId(a[0]) && typeof a[1] === "boolean",
  checkBridge: (a): a is [string] => a.length === 1 && isId(a[0]),
  removeBridge: (a): a is [string] => a.length === 1 && isId(a[0]),
  linkBridgeChat: (a): a is [string, string, { botId: string; threadId?: string; chatName?: string }] =>
    a.length === 3 && isId(a[0]) && isId(a[1]) && isBridgeLinkInput(a[2]),
  unlinkBridgeChat: (a): a is [string, string] => a.length === 2 && isId(a[0]) && isId(a[1]),
  listBridgeApps: (a): a is [] => a.length === 0,
  linkSignal: (a): a is [Record<string, string>] => a.length === 1 && isNamedValues(a[0]),
  listMailboxes: (a): a is [] => a.length === 0,
  addMailbox: (a): a is [NewMailbox] => a.length === 1 && isNewMailbox(a[0]),
  checkMailbox: (a): a is [string] => a.length === 1 && isId(a[0]),
  removeMailbox: (a): a is [string] => a.length === 1 && isId(a[0]),
  setMailboxSmtp: (a): a is [string, { smtpHost: string; smtpPort?: number }] =>
    a.length === 2 && isId(a[0]) && isSmtp(a[1]),
  listRoutines: (a): a is [string?] => a.length <= 1 && optional(isId)(a[0]),
  createRoutine: (a): a is [string, NewRoutine] => a.length === 2 && isId(a[0]) && isNewRoutine(a[1]),
  updateRoutine: (a): a is [string, string, RoutineChange] =>
    a.length === 3 && isId(a[0]) && isId(a[1]) && isRoutineChange(a[2]),
  deleteRoutine: (a): a is [string, string] => a.length === 2 && isId(a[0]) && isId(a[1]),
  runRoutine: (a): a is [string, string] => a.length === 2 && isId(a[0]) && isId(a[1]),
  listLibrary: (a): a is [string] => a.length === 1 && isId(a[0]),
  pinLibraryItem: (a): a is [string, string, boolean] => a.length === 3 && isId(a[0]) && isId(a[1]) && isBoolean(a[2]),
  shareLibraryItem: (a): a is [string, string] => a.length === 2 && isId(a[0]) && isId(a[1]),
  setLibraryNetwork: (a): a is [string, string, boolean] =>
    a.length === 3 && isId(a[0]) && isId(a[1]) && isBoolean(a[2]),
  makeLibraryPublic: (a): a is [string, string] => a.length === 2 && isId(a[0]) && isId(a[1]),
  revokeLibraryPublic: (a): a is [string, string] => a.length === 2 && isId(a[0]) && isId(a[1]),
  libraryContent: (a): a is [string, string] => a.length === 2 && isId(a[0]) && isId(a[1]),
  viewLibraryItem: (a): a is [string, string] => a.length === 2 && isId(a[0]) && isId(a[1]),
  listTasks: (a): a is [string] => a.length === 1 && isId(a[0]),
  setTaskState: (a): a is [string, string, TaskState] =>
    a.length === 3 && isId(a[0]) && isId(a[1]) && (TASK_STATES as readonly unknown[]).includes(a[2]),
  listMemories: (a): a is [] => a.length === 0,
  updateMemory: (a): a is [string, MemoryChange] => a.length === 2 && isId(a[0]) && isMemoryChange(a[1]),
  deleteMemory: (a): a is [string] => a.length === 1 && isId(a[0]),
  setBotMemory: (a): a is [string, boolean] => a.length === 2 && isId(a[0]) && isBoolean(a[1]),
  team: (a): a is [] => a.length === 0,
  createInvite: (a): a is [] => a.length === 0,
  invite: (a): a is [InviteRequest] => a.length === 1 && isInviteRequest(a[0]),
  updateTeam: (a): a is [TeamChange] => a.length === 1 && isTeamChange(a[0]),
  transferOwnership: (a): a is [string] => a.length === 1 && isId(a[0]),
  revokeInvite: (a): a is [string] => a.length === 1 && isId(a[0]),
  inviteLink: (a): a is [string] => a.length === 1 && isId(a[0]),
  removePerson: (a): a is [string] => a.length === 1 && isId(a[0]),
  setPersonRole: (a): a is [string, "admin" | "member"] =>
    a.length === 2 && isId(a[0]) && (a[1] === "admin" || a[1] === "member"),
  botSecretNames: (a): a is [string] => a.length === 1 && isId(a[0]),
  addBotToTeam: (a): a is [string, boolean | string[]] =>
    a.length === 2 && isId(a[0]) && (isBoolean(a[1]) || isSecretNames(a[1])),
  listProposals: (a): a is [string] => a.length === 1 && isId(a[0]),
  decideProposal: (a): a is [string, string, "approve" | "reject"] =>
    a.length === 3 && isId(a[0]) && isId(a[1]) && (a[2] === "approve" || a[2] === "reject"),
  promoteMemories: (a): a is [string, string[]] => a.length === 2 && isId(a[0]) && isIds(a[1]),
  teamMemories: (a): a is [string] => a.length === 1 && isId(a[0]),
  demoteMemories: (a): a is [string, string[]] => a.length === 2 && isId(a[0]) && isIds(a[1]),
  deleteTeamMemory: (a): a is [string, string] => a.length === 2 && isId(a[0]) && isId(a[1]),
  setBotSharing: (a): a is [string, "private" | "team"] =>
    a.length === 2 && isId(a[0]) && (a[1] === "private" || a[1] === "team"),
  setComputerSharing: (a): a is [string, "private" | "team"] =>
    a.length === 2 && isId(a[0]) && (a[1] === "private" || a[1] === "team"),
  listSkills: (a): a is [] => a.length === 0,
  getSkill: (a): a is [string] => a.length === 1 && isId(a[0]),
  updateSkill: (a): a is [string, SkillInput] => a.length === 2 && isId(a[0]) && isSkillInput(a[1]),
  deleteSkill: (a): a is [string] => a.length === 1 && isId(a[0]),
  wakeBotComputer: (a): a is [string] => a.length === 1 && isString(a[0]) && a[0] !== "",
  touchBotComputer: (a): a is [string] => a.length === 1 && isString(a[0]) && a[0] !== "",
  computerSettings: (a): a is [] => a.length === 0,
  gatewaySettings: (a): a is [] => a.length === 0,
  sandboxes: (a): a is [] => a.length === 0,
  setSandboxKey: (a): a is [string, string] =>
    a.length === 2 && isSandboxId(a[0]) && isString(a[1]) && a[1].trim() !== "" && a[1].length <= 500,
  removeSandboxKey: (a): a is [string] => a.length === 1 && isSandboxId(a[0]),
  botSandbox: (a): a is [string] => a.length === 1 && isId(a[0]),
  setBotSandbox: (a): a is [string, string] => a.length === 2 && isId(a[0]) && isSandboxId(a[1]),
  voiceSettings: (a): a is [] => a.length === 0,
  setVoiceSettings: (a): a is [{ provider?: "local" | "openai"; whisperUrl?: string; piperUrl?: string }] =>
    a.length === 1 &&
    isRecord(a[0]) &&
    Object.keys(a[0]).every((k) => k === "provider" || k === "whisperUrl" || k === "piperUrl") &&
    (a[0].provider === undefined || a[0].provider === "local" || a[0].provider === "openai") &&
    optional(isEngineUrl)(a[0].whisperUrl) &&
    optional(isEngineUrl)(a[0].piperUrl),
  checkVoice: (a): a is [{ whisperUrl?: string; piperUrl?: string }] =>
    a.length === 1 &&
    isRecord(a[0]) &&
    Object.keys(a[0]).every((k) => k === "whisperUrl" || k === "piperUrl") &&
    optional(isEngineUrl)(a[0].whisperUrl) &&
    optional(isEngineUrl)(a[0].piperUrl),
  setVoiceKey: (a): a is [string] => a.length === 1 && isString(a[0]) && a[0].trim() !== "" && a[0].length <= 500,
  removeVoiceKey: (a): a is [] => a.length === 0,
  voiceVoices: (a): a is [] => a.length === 0,
  voiceLanguages: (a): a is [] => a.length === 0,
  transcribe: (a): a is [Uint8Array, string, string?] =>
    a.length >= 2 && a.length <= 3 && isAudio(a[0]) && isAudioType(a[1]) && optional(isShortString)(a[2]),
  speak: (a): a is [string, string?, string?, number?] =>
    a.length >= 1 &&
    a.length <= 4 &&
    isString(a[0]) &&
    a[0].trim() !== "" &&
    a[0].length <= 4000 &&
    optional(isId)(a[1]) &&
    optional(isShortString)(a[2]) &&
    optional(isSpeed)(a[3]),
  voiceTurn: (a): a is [string, Uint8Array, string, string?] =>
    a.length >= 3 && a.length <= 4 && isId(a[0]) && isAudio(a[1]) && isAudioType(a[2]) && optional(isShortString)(a[3]),
  modelRoles: (a): a is [] => a.length === 0,
  teachInfo: (a): a is [string] => a.length === 1 && isId(a[0]),
  teachDraft: (a): a is [string, Uint8Array[], string, number, string?] =>
    a.length >= 4 &&
    a.length <= 5 &&
    isId(a[0]) &&
    isFrames(a[1]) &&
    (a[2] === "image/jpeg" || a[2] === "image/png") &&
    typeof a[3] === "number" &&
    Number.isFinite(a[3]) &&
    a[3] >= 0 &&
    optional(isText(2000))(a[4]),
  teachSave: (a): a is [string, SkillDraft] => a.length === 2 && isId(a[0]) && isSkillDraft(a[1]),
  integrationSources: (a): a is [] => a.length === 0,
  integrationCatalog: (a): a is [string, string?] =>
    (a.length === 1 || a.length === 2) && isString(a[0]) && a[0].length <= 200 && optional(isShortString)(a[1]),
  integrationConnections: (a): a is [] => a.length === 0,
  connectIntegration: (a): a is [IntegrationApp, string] =>
    a.length === 2 && isIntegrationApp(a[0]) && isString(a[1]) && a[1].trim() !== "" && a[1].length <= 80,
  removeIntegration: (a): a is [IntegrationSource, string] => a.length === 2 && isIntegrationSource(a[0]) && isId(a[1]),
  signInIntegrationAgain: (a): a is ["google" | "microsoft", string] =>
    a.length === 2 && (a[0] === "google" || a[0] === "microsoft") && isId(a[1]),
  startDeviceSignIn: (a): a is ["google" | "microsoft", string] =>
    a.length === 2 && (a[0] === "google" || a[0] === "microsoft") && isId(a[1]),
  deviceSignInStatus: (a): a is ["google" | "microsoft", string] =>
    a.length === 2 && (a[0] === "google" || a[0] === "microsoft") && isId(a[1]),
  setIntegrationBots: (a): a is [IntegrationSource, string, string[] | null] =>
    a.length === 3 &&
    isIntegrationSource(a[0]) &&
    isId(a[1]) &&
    (a[2] === null || (Array.isArray(a[2]) && a[2].length <= 200 && a[2].every(isId))),
  setIntegrationShared: (a): a is [IntegrationSource, string, boolean] =>
    a.length === 3 && isIntegrationSource(a[0]) && isId(a[1]) && typeof a[2] === "boolean",
  setComposioKey: (a): a is [string] => a.length === 1 && isString(a[0]) && a[0].trim() !== "" && a[0].length <= 500,
  setPipedreamKeys: (a): a is [PipedreamKeys] => a.length === 1 && isPipedreamKeys(a[0]),
  removeIntegrationKey: (a): a is ["composio" | "pipedream"] =>
    a.length === 1 && (a[0] === "composio" || a[0] === "pipedream"),
  setModelRoles: (a): a is [{ roles?: Partial<ModelRoles> | null; approvals?: ApprovalMode }] =>
    a.length === 1 && isRolesChange(a[0]),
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
  setGatewaySettings: (a): a is [Partial<GatewaySettings>] => {
    const s = a[0] as { resumeAfterRestart?: unknown } | undefined;
    return (
      a.length === 1 &&
      typeof s === "object" &&
      s !== null &&
      Object.keys(s).every((k) => k === "resumeAfterRestart") &&
      (s.resumeAfterRestart === undefined || isBoolean(s.resumeAfterRestart))
    );
  },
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

/** A cancellable call's id from the renderer, checked. */
export const isCallId = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 64;
