// Shared types for the agent gateway.
//
// The UI only ever sees TranscriptEntry objects, modeled on the reference app's
// transcript entries (seq + updated_seq, appended or updated in place).
// Providers only ever emit ProviderEvent objects. The gateway translates
// between the two, so the UI never knows which backend a bot runs on.

/** Every provider the gateway knows. One list for the type and for validating input. */
export const PROVIDER_IDS = [
  "claude",
  "codex",
  "cursor",
  "openai",
  "xai",
  "openrouter",
  "ollama",
  "lmstudio",
  "gemini",
  "fake",
] as const;

export type ProviderId = (typeof PROVIDER_IDS)[number];

export const isProviderId = (v: unknown): v is ProviderId => PROVIDER_IDS.includes(v as ProviderId);

export type EntryBody =
  /**
   * clientNonce: echoed from the sender, so a client can match its pending copy to this entry. `from`: sent by
   * another bot (#131), not the user. `routine`: started by one of the bot's routines (#33), not typed by the user.
   */
  | {
      kind: "user_message";
      text: string;
      clientNonce?: string;
      from?: MessageSender;
      routine?: RoutineMark;
      /** Who sent it, on a gateway with a team (#285): their account id. */
      authorId?: string;
      /** Sent through a messaging bridge (#320): the app and its own id for the sender, as metadata. */
      via?: BridgeSender;
    }
  | { kind: "assistant_text"; text: string; streaming: boolean }
  /** A tool step. `unknown`: it was running when the gateway stopped, so it may or may not have finished (#369). */
  | { kind: "status"; label: string; tool: string; state: "running" | "done" | "failed" | "unknown" }
  | {
      kind: "approval";
      tool: string;
      summary: string;
      input: Record<string, unknown>;
      state: "pending" | "approved" | "denied" | "expired";
      reason?: string;
      /** Its run was cut off by a restart (#370): answering it resumes the run with the answer. */
      orphaned?: true;
    }
  /** A question with lettered choices; with allowCustom the user may type their own answer. */
  | {
      kind: "choice";
      prompt: string;
      options: ChoiceOption[];
      allowCustom: boolean;
      state: "pending" | "answered" | "expired";
      answer?: string;
      /** Its run was cut off by a restart (#370): answering it resumes the run with the answer. */
      orphaned?: true;
    }
  /** An interactive card (#19): a widget or a form. `card.kind` is its kind, the rest of `card` its payload. */
  | { kind: "card"; card: CardRequest; state: "pending" | "answered" | "expired"; answer?: CardAnswer }
  | { kind: "error"; message: string }
  /**
   * A note from the app itself, such as "Switched to Ollama". `reset`: the conversation started over here (start
   * fresh, a provider switch), so nothing before it is in the bot's memory.
   */
  | { kind: "notice"; text: string; reset?: true }
  /** What a helper (a subagent, #260) the bot started came back with: its summary, or what went wrong. */
  | {
      kind: "subagent_result";
      goal: string;
      tools: string[];
      state: SubagentResult["state"];
      summary: string;
    }
  | {
      kind: "run";
      provider: ProviderId;
      state: "running" | "finished" | "interrupted" | "failed";
      /** What this run cost, where the provider reports it. */
      costUsd?: number;
      /** The app stopped this run (a crash, quitting), not the user: it can be resumed (#22). */
      cutOff?: true;
      /** This cut-off run was resumed by a later run. */
      resumed?: true;
      /** The cut-off run this one resumes. */
      resumes?: string;
      /** The gateway tried to resume this cut-off run by itself on start (#369): never again, even if that failed. */
      autoResume?: "tried";
      /** Tokens this run used, where the provider reports them (#21). */
      usage?: TokenUsage;
      /**
       * The provider's running cost total for its session at the run's end, with the session it belongs to: the next
       * run on that session takes its share from here (kept whether or not the run reached a checkpoint).
       */
      sessionCost?: { sessionId: string; usd: number };
      /** Where the provider session stood when the run ended: a later run can fork from here (roll back, threads). */
      checkpoint?: { sessionId: string; at: string };
    };

export type EntryKind = EntryBody["kind"];

/** Settings for the whole gateway, in <dataDir>/gateway-settings.json (#369). */
export interface GatewaySettings {
  /** Resume runs a restart cut off, on start (FR-RUN-1). Off: they wait for the user's Resume, as before Phase 12. */
  resumeAfterRestart: boolean;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface ChoiceOption {
  label: string;
  value: string;
}

/** Card kinds a client can show. It names the ones it can with each message; agents fall back to text otherwise. */
export const CARD_KINDS = ["widget", "form", "secret"] as const;
export type CardKind = (typeof CARD_KINDS)[number];

export const isCardKind = (v: unknown): v is CardKind => (CARD_KINDS as readonly unknown[]).includes(v);

/** Pick one option. */
export interface WidgetCard {
  kind: "widget";
  prompt: string;
  options: ChoiceOption[];
}

export interface FormField {
  /** The key in the answer. */
  name: string;
  label: string;
  type: "text" | "textarea" | "select" | "checkbox";
  /** Select only. */
  options?: string[];
  required?: boolean;
  placeholder?: string;
}

/** Fill in a few fields. */
export interface FormCard {
  kind: "form";
  title: string;
  fields: FormField[];
  submitLabel?: string;
}

/**
 * Ask for a password or key (#20). The value goes to the OS keychain and to the bot's commands as the environment
 * variable `name`; the transcript and the model only ever see that it was saved.
 */
export interface SecretCard {
  kind: "secret";
  /** Also the environment variable: upper case, like GITHUB_TOKEN. */
  name: string;
  label: string;
  reason?: string;
}

export type CardRequest = WidgetCard | FormCard | SecretCard;

/** A card's answer as stored and given to the run. A secret's never holds the value. */
export type CardAnswer =
  | { kind: "widget"; value: string }
  | { kind: "form"; values: Record<string, string | boolean> }
  | { kind: "secret"; saved: boolean };

/** What a client sends to answer a card: a secret card's carries the value, which the gateway keeps out of storage. */
export type CardAnswerIn = CardAnswer | { kind: "secret"; value: string } | { kind: "secret"; declined: true };

export interface ChoiceRequest {
  prompt: string;
  options: ChoiceOption[];
  allowCustom: boolean;
}

export interface TranscriptEntry {
  /** Position of the entry in the conversation. Never changes. */
  seq: number;
  /** Bumped every time the entry changes. Clients resume with `since=<last updatedSeq>`. */
  updatedSeq: number;
  id: string;
  botId: string;
  body: EntryBody;
  /** The id of the run (its run entry) this entry was written in, or that a user message started. */
  runId?: string;
  /** In a thread: the id of the thread's root entry, in the main conversation. Absent in the main conversation. */
  threadId?: string;
  /** In a group chat (#37): the bot whose run wrote this entry. Absent for the user's messages and the room's own. */
  speaker?: string;
  /** Rolled back: kept in the log, shown nowhere, and forgotten by the bot. */
  hidden?: true;
  /** The user's reactions to this message, in the order added, each once (from `REACTIONS`). */
  reactions?: string[];
  /** The user's rating of a bot message. Kept on this machine; never shown to the model or sent anywhere. */
  feedback?: Feedback;
  createdAt: number;
  updatedAt: number;
}

/** The reactions the hover bar offers (reference/screens/37-reaction.png). */
export const REACTIONS = ["👍", "👎", "❤️", "😂", "🎉"] as const;

export const isReaction = (v: unknown): v is (typeof REACTIONS)[number] =>
  (REACTIONS as readonly unknown[]).includes(v);

export type Feedback = "up" | "down";

/** What `TranscriptStore.mark` may change on an entry: everything but its body, position and identity. */
export interface EntryMarks {
  hidden?: true;
  reactions?: string[];
  feedback?: Feedback;
}

/** Avatar outlines. Our own simple shapes; the initial sits on top. */
export const AVATAR_SHAPES = [
  "circle",
  "square",
  "diamond",
  "hexagon",
  "pentagon",
  "octagon",
  "triangle",
  "star",
  "flower",
  "cloud",
  "shield",
  "drop",
] as const;
export type AvatarShape = (typeof AVATAR_SHAPES)[number];

/** Avatar colors, by the names the app's theme defines (`--color-bot-*`). */
export const AVATAR_COLORS = [
  "white",
  "brown",
  "red",
  "orange",
  "amber",
  "green",
  "teal",
  "blue",
  "purple",
  "pink",
  "gray",
] as const;
export type AvatarColor = (typeof AVATAR_COLORS)[number];

export const isAvatarShape = (v: unknown): v is AvatarShape => (AVATAR_SHAPES as readonly unknown[]).includes(v);
export const isAvatarColor = (v: unknown): v is AvatarColor => (AVATAR_COLORS as readonly unknown[]).includes(v);

/** A color for a new bot: the first that no bot uses yet, so it stands apart; amber when all are taken. */
export function freeColor(bots: readonly { avatar: { color: string } }[]): AvatarColor {
  const used = new Set(bots.map((b) => b.avatar.color));
  return AVATAR_COLORS.find((c) => !used.has(c)) ?? "amber";
}

/** Longest bot name, in characters. */
export const MAX_BOT_NAME = 40;

export interface Avatar {
  /** An `AvatarShape`; files from before shapes existed may hold other names, which draw as a circle. */
  shape: string;
  /** An `AvatarColor`; unknown names draw in the default color. */
  color: string;
}

/** What creating a bot takes. Everything else starts from the main bot. */
export interface NewBot {
  name: string;
  avatar?: { shape: AvatarShape; color: AvatarColor };
}

export interface Bot {
  id: string;
  name: string;
  provider: ProviderId;
  model?: string;
  /** Overrides the provider's server for this bot (e.g. an Ollama on another machine). */
  baseUrl?: string;
  avatar: Avatar;
  /** Shown above the sidebar's divider, with the main bot. */
  pinned?: boolean;
  /** Left out of the sidebar (still there, and can be shown again). */
  hidden?: boolean;
  /** Provider session to resume, so each bot keeps one long-running conversation. */
  sessionId?: string;
  /** Provider the stored session belongs to. A session is dropped when the provider changes. */
  sessionProvider?: ProviderId;
  /** A checkpoint of `sessionId` to fork from on the next run (after a roll back). */
  sessionAt?: string;
  /** Each thread's own session, by the thread's root entry id. */
  threadSessions?: Record<string, ConversationSession>;
  /** Names of the secrets the user gave this bot (#20); the values are in the OS keychain, never here. */
  secretNames?: string[];
  /** Model roles for this bot (#165), over the account's. Pi-backed bots only. */
  roles?: Partial<ModelRoles>;
  /** "automatic": the approval model decides tool approvals, asking the user only when it isn't sure (#165). */
  approvals?: ApprovalMode;
  /** How this bot sounds and what it listens for in voice chat (#36). */
  voice?: BotVoice;
  /** A team bot (#399): everyone on the team uses it; members' changes become proposals. */
  team?: true;
  /** Who added it to the team (#399): they, and the team's owner and admins, decide its proposals. */
  ownerId?: string;
}

/** A bot's voice settings (#36): a voice id of the current speech provider, a speed (0.5 to 2), a language or auto. */
export interface BotVoice {
  voice?: string;
  speed?: number;
  language?: string;
}

/** Where one conversation (the main one, or a thread) stands with its provider. */
export interface ConversationSession {
  sessionId?: string;
  sessionProvider?: ProviderId;
  /** A checkpoint of `sessionId` to fork from on the next run. */
  sessionAt?: string;
}

/** A bot as the API shows it: the provider sessions are the gateway's business. */
export type PublicBot = Omit<Bot, "sessionId" | "sessionProvider" | "sessionAt" | "threadSessions" | "secretNames"> & {
  /** Who owns it and who sees it (#284); the gateway's list always says. */
  sharing?: Sharing;
  computerSharing?: Sharing;
  /** How many secrets it was given with request_secret (#308); absent when none. Never their names or values. */
  secretCount?: number;
  /** A team bot's newest activity (#399), ms since the epoch; absent before its first message. */
  lastActiveAt?: number;
  /** A team bot's routines this person sees (#399). */
  routines?: { id: string; name: string }[];
};

/** What a bot is doing right now, for the sidebar. Sent as a snapshot of every bot whenever one changes. */
export interface BotActivity {
  botId: string;
  running: boolean;
  /** How the bot's last run since the gateway started ended; absent before its first. Lets a client react to it. */
  lastRun?: RunOutcome["status"];
  /** The group chat (#37) it's answering in, while it is: its own chat has nothing new from that run. */
  room?: string;
}

/** Where a provider's API key came from. */
export type KeySource = "keychain" | "env";

/** One row of GET /providers. Never includes a key. */
export interface ProviderSummary extends ProviderInfo {
  id: ProviderId;
  needsKey: boolean;
  keySource: KeySource | null;
}

// ---------- provider contract ----------

export interface RunRequest {
  botId: string;
  botName: string;
  prompt: string;
  sessionId?: string;
  /**
   * With `sessionId`: continue from this checkpoint (one the provider reported) in a new session, leaving the
   * original as it was. The new session's id comes back as the usual `session` event.
   */
  resumeAt?: string;
  model?: string;
  baseUrl?: string;
  /**
   * The session's reported cost total before this run (from the last run on it, or the run at a fork point). Lets a
   * provider whose cost is a session total (Claude) report this run's share. Absent when not known.
   */
  costBase?: number;
  /** The card kinds the user's app can show; none means ask in plain text. */
  cardKinds?: CardKind[];
  /**
   * The bot's secrets by name, read when a command runs (so one saved earlier in the run works). Only for the
   * environment of commands the provider runs itself and for redacting their output: never logged, never sent.
   */
  secrets?: () => Readonly<Record<string, string>>;
  /** The bot's computer: the directory the agent works in. */
  workspaceDir: string;
  /** The bot's container (#100), where its commands run; absent when the bot's computer is a plain folder. */
  sandbox?: SandboxRef;
  /** The user's own computer, when it's connected (#112): tools for it go through the user's rules and cards. */
  local?: LocalAccess;
  /** The user's other bots (#131): what they're doing, their chats, and messaging them. */
  peers?: PeerAccess;
  /** This bot's own routines (#33): listing, creating, changing and deleting them, each change after a card. */
  routines?: RoutineAccess;
  /** This bot's memory (#256), when it's on: the memory tools and the context block. */
  memory?: MemoryAccess;
  /** The skills every bot shares (#257): their names in the context, and the skill tools. */
  skills?: SkillAccess;
  /** The user's connected apps (#34) this bot may use: their tools, each call through the user's permissions. */
  connectors?: ConnectorAccess;
  /** The user's vault (#35): listing it, and using an item after the user approves. Loop and Claude runs only. */
  vault?: VaultAccess;
  /** A turn in a group chat (#37): handing the conversation to another bot in the room. */
  room?: RoomAccess;
  /** This bot's Library (#258): saving and listing its pages, documents, files and apps. */
  library?: LibraryAccess;
  /** This bot's tasks and to-dos (#259). */
  tasks?: TaskAccess;
  /** Starting helpers (#260): child runs with a goal and some of this run's tools. */
  subagents?: SubagentAccess;
  /** When set, the only tools this run is offered, by name (a helper's, #260). */
  allowedTools?: readonly string[];
  /** Persona and product instructions appended to the provider's own system prompt. */
  instructions: string;
  /** The bot's screen and browser (#167, #169), when its computer has a desktop. */
  computer?: RunComputer;
  /** The bot's cloud sandbox (#170): the gateway's shell and file tools work there, not in `workspaceDir`. */
  remote?: RunRemote;
  /** Model roles for this run (#165): the account's, under the bot's, under the routine's. */
  roles?: Partial<ModelRoles>;
  approvals?: ApprovalMode;
  /** This run resumes one the app cut off (#22): a provider may restore what it pinned at a pause (#165). */
  resuming?: true;
  signal: AbortSignal;
}

export type ProviderEvent =
  | { type: "session"; sessionId: string }
  /** The point the session has reached, as a string the provider understands in `resumeAt`. The last one counts. */
  | { type: "checkpoint"; at: string }
  /**
   * Usage (#21): tokens add up over a run's events; `costUsd` is this run's share where the provider reports one;
   * `sessionCostUsd` is the provider's running total for the session (Claude), kept for the next run's share.
   */
  | { type: "usage"; inputTokens?: number; outputTokens?: number; costUsd?: number; sessionCostUsd?: number }
  /** A piece of streamed text for one text block. */
  | { type: "text_delta"; blockId: string; text: string }
  /** The complete text of one block (replaces anything streamed so far). */
  | { type: "text"; blockId: string; text: string }
  | { type: "tool_start"; toolUseId: string; tool: string; summary: string }
  | { type: "tool_end"; toolUseId: string; ok: boolean }
  /** A line for the transcript from the provider, such as a switch to a fallback model (#165). */
  | { type: "notice"; text: string };

export interface ApprovalRequest {
  tool: string;
  summary: string;
  input: Record<string, unknown>;
}

/** `cardId`: set by the gateway on an allow, so what was allowed can name its card (#31). */
export type ApprovalDecision = { allow: true; cardId?: string } | { allow: false; reason: string };

export interface RunCallbacks {
  emit(event: ProviderEvent): void;
  /** Ask the user to approve a tool call. Resolves when they answer, or denies if the run is aborted. */
  requestApproval(request: ApprovalRequest, signal: AbortSignal): Promise<ApprovalDecision>;
  /** Ask the user a question with choices. Resolves with the answer, or undefined if the run is stopped. */
  requestChoice?(request: ChoiceRequest, signal: AbortSignal): Promise<string | undefined>;
  /** Shows a card (of a kind in `RunRequest.cardKinds`) and waits for its answer; undefined if the run is stopped. */
  requestCard?(card: CardRequest, signal: AbortSignal): Promise<CardAnswer | undefined>;
}

export interface RunOutcome {
  status: "finished" | "interrupted" | "failed";
  sessionId?: string;
  costUsd?: number;
  error?: string;
}

export interface ProviderInfo {
  label: string;
  /** Runs on this machine (no account or key needed). */
  local: boolean;
  /** Has what it needs to run: a key, or nothing needed. */
  configured: boolean;
}

export interface AgentProvider {
  readonly id: ProviderId;
  run(request: RunRequest, callbacks: RunCallbacks): Promise<RunOutcome>;
  /** For the provider list in Settings. */
  info?(): ProviderInfo;
  /** The models this provider can run, when it can list them. */
  listModels?(signal: AbortSignal, baseUrl?: string): Promise<string[]>;
}

/** A bot's computer for the bot panel (#106): a plain folder, or a container and its live desktop when awake. */
export type BotComputerStatus =
  | { kind: "folder" }
  | {
      kind: "container";
      state: "absent" | "asleep" | "awake";
      /** The desktop's WebSocket (on 127.0.0.1) and VNC password; only when awake. */
      desktop?: { url: string; password: string };
    };

/** Which kind of computer bots get (#100), for Settings: their own containers, or plain folders and why. */
export type ComputerStatus =
  | { mode: "container"; runtime: "docker" | "podman" }
  /** `chosen`: folders were picked on purpose, not for want of a runtime. */
  | { mode: "folder"; reason: string; chosen?: boolean };

/**
 * A bot's container, as plain data a run carries (#100): how to reach it. container/sandbox.ts runs commands in it.
 * Plain data, so these shared types stay free of Node's.
 */
export interface SandboxRef {
  /** The runtime's command line, docker or podman (and, for tests, arguments before the subcommand). */
  readonly cli: string;
  readonly cliArgs?: readonly string[];
  readonly container: string;
  /** The workspace's path inside the container. */
  readonly home: string;
  /** The shell commands run in. */
  readonly shell: "bash";
  /** The bot's sign-in folder on the host, mounted as /run/signin (#102): Codex's and Cursor's copies go here. */
  readonly signinDir?: string;
}

/** How long a bot's computer may sit idle before it sleeps (#29): minutes, or null for never. */
export const SLEEP_CHOICES = [15, 30, 60, 240] as const;
export type ComputerSettings = { sleepAfterMinutes: (typeof SLEEP_CHOICES)[number] | null };

// The local executor (#30): requests the gateway sends to the helper on the user's own computer, and what comes back.

/** What allowed a request to act on the user's computer: a one-time approval, or a standing grant (#31). */
export type LocalAuthorization = { approval: string } | { grant: string };

/** The local tools the helper offers. */
export const LOCAL_TOOLS = ["list", "open"] as const;
export type LocalToolName = (typeof LOCAL_TOOLS)[number];

/** What a request does on the user's computer. Paths there are absolute, or from the helper's home folder. */
export type LocalAction =
  | { kind: "exec"; command: string; cwd?: string; timeoutMs?: number }
  /** A file from the user's computer (`path`) into the bot's workspace (`to`, relative to it). */
  | { kind: "upload"; path: string; to: string }
  /** A file from the bot's workspace (`from`, relative to it) onto the user's computer (`path`). */
  | { kind: "download"; from: string; path: string }
  | { kind: "tool"; name: LocalToolName; input: { path: string } };

/** A request as the gateway's modules make it. */
export type NewLocalRequest = LocalAction & { botId: string; authorizedBy: LocalAuthorization };

/** A request as the helper receives it. A download carries its file's hash and size, which the helper checks. */
export type LocalRequest =
  | (Exclude<NewLocalRequest, { kind: "download" }> & { id: string })
  | (Extract<NewLocalRequest, { kind: "download" }> & { id: string; sha256: string; bytes: number })
  | { id: string; kind: "cancel"; target: string }
  /** What the user's rules say about an action (#31): runs nothing, answers `LocalCheck`. */
  | { id: string; kind: "check"; botId: string; action: LocalAction };

/** What the helper sends back about a request. */
export type LocalFrame = { requestId: string } & (
  | { type: "output"; text: string }
  | { type: "done"; exitCode?: number | null; bytes?: number; result?: unknown }
  | { type: "error"; message: string }
  | { type: "refused"; reason: string }
);

/** How a request ended, for the module that made it. */
export type LocalResult =
  | { ok: true; exitCode?: number | null; output?: string; bytes?: number; result?: unknown }
  | { ok: false; refused?: true; message: string };

/** What the helper says about itself when it connects. */
export interface LocalHello {
  machineId: string;
  /** The computer's host name. */
  name: string;
  platform: string;
  /** The shell commands run in, so a bot writes them in its syntax. */
  shell: string;
  /** Where relative paths on this computer start: the user's home folder. */
  localRoot: string;
  capabilities: string[];
}

/** Whether the user's computer is connected, and which. */
export type LocalStatus = { online: boolean; machine?: { name: string; platform: string; shell: string } };

// Approvals and standing grants for local actions (#31). Kept on the user's computer; the helper decides.

/** The kinds of local action a rule can cover. */
export const LOCAL_KINDS = ["exec", "upload", "download", "list", "open"] as const;
export type LocalKind = (typeof LOCAL_KINDS)[number];

/** A standing decision the user made. */
export interface LocalRule {
  id: string;
  /** One bot, or "*" for every bot. */
  botId: string;
  kind: LocalKind;
  /** exec: the command, or a prefix ending in " *". The others: a folder the path must be in. None: anything. */
  match?: string;
  decision: "allow" | "refused";
  createdAt: string;
}

export type LocalExecution = "ask" | "off";
export interface LocalGrants {
  execution: LocalExecution;
  rules: LocalRule[];
}

/** What the rules say about one action: `rule` is the allow rule that covers it. */
export type LocalCheck =
  | { decision: "allow"; rule: string }
  | { decision: "ask" }
  | { decision: "refused"; why: "off" | "rule" };

/** What a local approval card carries (#31): the action, and the computer it's for, for the app to show and pass on. */
export interface LocalCardInput {
  local: LocalAction;
  machine: { name: string; platform: string; localRoot: string };
}

/** The user's computer, as a bot's tools describe it (#112). */
export interface LocalMachine {
  name: string;
  platform: string;
  shell: string;
  localRoot: string;
}

/** A run's way to act on the user's computer (#112): already bound to its bot; the user's rules or a card decide. */
export interface LocalAccess {
  machine: LocalMachine;
  act(
    action: LocalAction,
    opts: { signal: AbortSignal; requestApproval: RunCallbacks["requestApproval"] },
  ): Promise<LocalResult>;
}

/** The bot that sent a message to another (#131), as it was when it sent it. */
export interface MessageSender {
  botId: string;
  name: string;
  avatar: Avatar;
}

/**
 * A run's view of the user's other bots (#131), for the bot tools. Each answer is text for the model; none throws
 * for something the bot did wrong (an unknown bot, a busy one), which comes back with `ok: false`.
 */
export interface PeerAccess {
  /** Every bot and what it's doing. */
  list(): string;
  /** A bot's latest turns of its main chat. */
  read(bot: string, turns: number): { ok: boolean; text: string };
  /** Sends a message to a bot, which starts working on it; with `wait`, gives back its reply. */
  message(
    bot: string,
    text: string,
    opts: { wait: boolean; signal: AbortSignal },
  ): Promise<{ ok: boolean; text: string }>;
}

// Routines (#33): a bot does a job on a schedule, or when a script on this computer calls its webhook.

/** What started a routine's run. */
export type RoutineTrigger = "schedule" | "webhook" | "manual" | "email";

/** A routine's email trigger (#281): mail from one of `from` arriving in the mailbox starts it. */
export interface EmailTrigger {
  mailboxId: string;
  /** Addresses (ana@example.com) or whole domains (@example.com), lower case; at least one. */
  from: string[];
  /** Matches anywhere in the subject, any case. */
  subjectContains?: string;
  /** Save the email's attachments to the bot's workspace before the run. */
  saveAttachments?: boolean;
}

/** An email as a routine's history shows it. */
export interface RoutineEmail {
  from: string;
  subject: string;
}

/** A file written to a bot's workspace before a run, by its path within the workspace ("/" between parts). */
export interface RunFile {
  path: string;
  content: Uint8Array;
}

/** Something that happened to a routine: a run, or an email it skipped. */
export interface RoutineEvent {
  at: number;
  trigger: RoutineTrigger;
  runId?: string;
  late?: true;
  /** "rate": the mailbox had started 20 runs in the hour. */
  skipped?: "rate";
  email?: RoutineEmail;
  /** This run resumes the routine's run a restart cut off (#371): the event before it with `resumes` as its runId. */
  resumed?: true;
  /** The cut-off run this one resumes. */
  resumes?: string;
  /** How the run ended, once it has (#371). A run cut off by a restart has none: its `resumed` event follows it. */
  outcome?: RunOutcome["status"];
}

/** On a message a routine started: which routine, what started it, and whether it ran later than its time. */
export interface RoutineMark {
  id: string;
  name: string;
  trigger: RoutineTrigger;
  late?: true;
}

export interface Routine {
  id: string;
  botId: string;
  name: string;
  /** What the bot is asked to do each time. */
  prompt: string;
  /** Five-field cron in the computer's local time. None: it runs only from its webhook or Run now. */
  schedule?: string;
  /** Has a webhook; its token is in the secret store, never here. */
  webhook: boolean;
  paused: boolean;
  createdAt: number;
  /** The latest scheduled time dealt with: times at or before it never fire (no backfill, missed times run once). */
  lastDueAt: number;
  lastRun?: { at: number; trigger: RoutineTrigger; runId: string; late?: true };
  /** Model roles for this routine's runs (#165), over the bot's. */
  roles?: Partial<ModelRoles>;
  /** Starts when a matching email arrives (#281). */
  email?: EmailTrigger;
  /** Mail that arrived before this (the trigger was set, changed or resumed) never fires. */
  emailSince?: number;
  /** The newest events, newest first (20 at most). */
  history?: RoutineEvent[];
  /**
   * A team bot's routine (#400): the whole team sees it. Its runs still belong to its owner, whose memory, vault
   * and approvals they use.
   */
  forTeam?: true;
}

/** A routine as the API shows it: its schedule in words, when it next runs, and its webhook's URL (never to a model). */
export interface PublicRoutine extends Omit<Routine, "lastDueAt"> {
  scheduleText?: string;
  nextRunAt?: number;
  webhookUrl?: string;
}

export interface NewRoutine {
  name: string;
  prompt: string;
  schedule?: string;
  webhook?: boolean;
  email?: EmailTrigger;
  /** On a team bot (#400): the team's routine. */
  forTeam?: boolean;
}

/** A change to a routine; `schedule: null` removes the schedule, `email: null` the email trigger. */
export interface RoutineChange {
  name?: string;
  prompt?: string;
  schedule?: string | null;
  webhook?: boolean;
  paused?: boolean;
  email?: EmailTrigger | null;
  /** Model roles for this routine's runs (#165); null removes them. Set by the user, never by a bot's tools. */
  roles?: Partial<ModelRoles> | null;
}

/** How a routine tool asks the user before it changes anything. */
export interface RoutineToolOpts {
  signal: AbortSignal;
  requestApproval: RunCallbacks["requestApproval"];
}

/** Something a bot remembers (#256), its own or shared with every bot. */
export interface Memory {
  id: string;
  botId: string;
  /** Whose memory it is on a team (#285); none: the team owner's (saved before teams) or local mode. */
  personId?: string;
  /** "team": a team bot's fact everyone's runs with that bot see (#400). Absent: "person", its person's alone. */
  scope?: MemoryScope;
  text: string;
  /** The run that saved it, or "settings" for an edit by the person. */
  source?: string;
  createdAt: number;
  updatedAt: number;
}

/** Whose a memory is (#400): one person's, or a team bot's for everyone. */
export const MEMORY_SCOPES = ["person", "team"] as const;
export type MemoryScope = (typeof MEMORY_SCOPES)[number];

/** Settings › Memory's view (#262): every memory, and the bots whose memory is off. */
export interface MemoryList {
  memories: Memory[];
  off: string[];
}

/** A change to a memory from Settings: new text, or sharing it with every bot. */
export interface MemoryChange {
  text?: string;
  shared?: true;
}

/** The bot id of a memory every bot sees. */
export const SHARED_MEMORY = "shared";

/** A run's view of its bot's memory (#256). `remember` throws MemoryError with a reason the model can read. */
export interface MemoryAccess {
  remember(text: string, shared: boolean): Memory;
  recall(query: string, limit: number): Memory[];
  forget(id: string): boolean;
  /** The context block for a prompt, or "" when there is nothing to add. */
  context(prompt: string): string;
}

/** A skill (#257) as listed: `DATA_DIR/skills/<slug>/SKILL.md`, shared by every bot. */
export interface SkillSummary {
  slug: string;
  name: string;
  description: string;
  updatedAt: number;
}

export interface Skill extends SkillSummary {
  /** The Markdown body of SKILL.md, after its front matter. */
  instructions: string;
}

/** What saving a skill takes, from the save_skill tool, Settings or Teach a task. */
export interface SkillInput {
  name: string;
  description: string;
  instructions: string;
}

/** A run's view of the skills (#257). `save` throws SkillError with a reason to show. */
export interface SkillAccess {
  list(): SkillSummary[];
  read(nameOrSlug: string): Skill | undefined;
  save(draft: SkillInput): Skill;
}

/** A run's view of its own bot's routines (#33). Answers are text for the model; none throws for a mistake. */
export interface RoutineAccess {
  list(): string;
  create(input: NewRoutine, opts: RoutineToolOpts): Promise<{ ok: boolean; text: string }>;
  update(ref: string, change: RoutineChange, opts: RoutineToolOpts): Promise<{ ok: boolean; text: string }>;
  remove(ref: string, opts: RoutineToolOpts): Promise<{ ok: boolean; text: string }>;
}

// Connected apps (#34): MCP servers the user adds, whose tools bots use through the user's permissions.

/** What a tool needs before it runs: nothing, the user's yes on a card, or it never runs. */
export type ToolPermission = "allow" | "ask" | "block";
export const TOOL_PERMISSIONS = ["allow", "ask", "block"] as const;

/** How the gateway reaches a connector's MCP server. Secret values (environment, headers) are in the secret store. */
export type ConnectorTransport =
  | { kind: "command"; command: string; args: string[]; envNames: string[] }
  | { kind: "url"; url: string; headerNames: string[] };

export interface Connector {
  id: string;
  /** Whose connected app it is on a team (#285); none: the team owner's (added before teams) or local mode. */
  personId?: string;
  name: string;
  /** A catalog entry's id, when it was added from the catalog. */
  catalogId?: string;
  transport: ConnectorTransport;
  enabled: boolean;
  /** "all", or the ids of the bots that get it. */
  bots: "all" | string[];
  /** The user's permission per tool name; a tool without one uses its default (read-only: allow, else ask). */
  permissions: Record<string, ToolPermission>;
  createdAt: number;
}

export type ConnectorStatus = "off" | "connecting" | "ready" | "needs-sign-in" | "error";

export interface ConnectorToolInfo {
  name: string;
  description: string;
  readOnly: boolean;
  permission: ToolPermission;
}

/** A connector as the API shows it: with its status and tools, never a secret value. */
export interface PublicConnector extends Connector {
  status: ConnectorStatus;
  error?: string;
  tools: ConnectorToolInfo[];
  /** Has sign-in tokens saved. */
  signedIn: boolean;
}

/** A hosted MCP server that signs in by itself (dynamic client registration). */
export interface CatalogEntry {
  id: string;
  name: string;
  url: string;
  description: string;
  /** For the catalog's filter (#291): one of the catalog's categories. */
  category?: string;
}

/** What adding a connector takes; `env` and `headers` carry values, which go to the secret store. */
export interface NewConnector {
  name: string;
  catalogId?: string;
  transport: { kind: "command"; command: string; args?: string[] } | { kind: "url"; url: string };
  env?: Record<string, string>;
  headers?: Record<string, string>;
  bots?: "all" | string[];
}

export interface ConnectorChange {
  name?: string;
  enabled?: boolean;
  bots?: "all" | string[];
  /** Merged into the saved permissions; null removes a tool's own setting. */
  permissions?: Record<string, ToolPermission | null>;
  /** Replaces the environment (command) or headers (URL); a value of "" keeps the saved one. */
  env?: Record<string, string>;
  headers?: Record<string, string>;
}

/** One connector tool as a run offers it. */
export interface RunConnectorTool {
  name: string;
  /** The connector's name and the tool's own name, for status rows. */
  app: string;
  tool: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/** A run's connector tools (#34), bound to its bot. A call goes through the user's permission for that tool. */
export interface ConnectorAccess {
  tools: readonly RunConnectorTool[];
  call(
    name: string,
    args: Record<string, unknown>,
    opts: { signal: AbortSignal; requestApproval: RunCallbacks["requestApproval"] },
  ): Promise<{ ok: boolean; text: string }>;
}

// The vault (#35): logins, payment cards and contact info.

export const VAULT_KINDS = ["login", "card", "contact"] as const;
export type VaultKind = (typeof VAULT_KINDS)[number];

export interface VaultAddress {
  line1: string;
  line2?: string;
  city: string;
  region?: string;
  postalCode: string;
  country: string;
}

/**
 * A vault item as `vault.json` keeps it and lists show it: never a password, card number, security code, notes,
 * address, email or phone. `grants`: bots that may use it without asking (never for a card).
 */
export interface VaultItem {
  id: string;
  /** Whose item it is on a team (#285); none: the team owner's (saved before teams) or local mode. */
  personId?: string;
  kind: VaultKind;
  title: string;
  createdAt: number;
  updatedAt: number;
  grants: string[];
  /** Login. */
  username?: string;
  sites?: string[];
  /** Card: the brand and last four digits, read from the number when it's saved. */
  brand?: string;
  last4?: string;
  expMonth?: number;
  expYear?: number;
  holder?: string;
  /** Contact info. */
  name?: string;
}

/** An item's private fields the app shows for editing; never its password, card number or security code. */
export interface VaultDetails {
  notes?: string;
  billing?: VaultAddress;
  email?: string;
  phone?: string;
  address?: VaultAddress;
}

/**
 * A new item, or a whole edit of one. On an edit, a missing password, number or code keeps the saved one; the other
 * fields replace what was saved, so a missing optional field clears it.
 */
export interface VaultInput {
  kind: VaultKind;
  title: string;
  grants?: string[];
  username?: string;
  password?: string;
  sites?: string[];
  notes?: string;
  holder?: string;
  number?: string;
  expMonth?: number;
  expYear?: number;
  cvc?: string;
  billing?: VaultAddress;
  name?: string;
  email?: string;
  phone?: string;
  address?: VaultAddress;
}

/** A run's view of the vault (#35). Answers are text for the model; none holds a secret value. */
export interface VaultAccess {
  list(): string;
  use(
    ref: string,
    site: string | undefined,
    reason: string,
    opts: { signal: AbortSignal; requestApproval: RunCallbacks["requestApproval"] },
  ): Promise<{ ok: boolean; text: string }>;
}

// Group chats (#37): rooms where several of the user's bots answer in turn.

/** A room as rooms.json keeps it. `sessions` and `seen` are per bot: its own session here, and what it was told. */
export interface Room {
  id: string;
  name: string;
  botIds: string[];
  leadId: string;
  createdAt: number;
  sessions: Record<string, ConversationSession>;
  /** The room chat's seq up to which each bot has been told what happened. */
  seen: Record<string, number>;
}

/** A room as the API shows it: `working` is the bot answering now, if one is. */
export interface PublicRoom {
  id: string;
  name: string;
  botIds: string[];
  leadId: string;
  createdAt: number;
  working: string | null;
  /** Answering a message: from the moment it's sent until its last turn (and hand-off) is done. */
  running: boolean;
  /** On a team (#284, #285): who owns it, and the people in it. */
  sharing?: Sharing;
  members?: { id: string; name: string }[];
}

export interface NewRoom {
  name: string;
  botIds: string[];
  leadId?: string;
}

export interface RoomChange {
  name?: string;
  botIds?: string[];
  leadId?: string;
}

/** A bot's turn in a room: it may hand the conversation to another bot there. */
export interface RoomAccess {
  handOff(bot: string, message: string): { ok: boolean; text: string };
}

/** The kinds of model API a connection can be (#163). Hosted OpenAI-compatible services use "openai-compatible". */
export const CONNECTION_KINDS = ["anthropic", "openai", "google", "openai-compatible"] as const;
export type ConnectionKind = (typeof CONNECTION_KINDS)[number];

/** What a model can do, recorded per model (#163). `contextLimit` is in tokens. */
export interface ModelCapabilities {
  images: boolean;
  thinking: boolean;
  contextLimit: number;
}

export interface ConnectionModel {
  id: string;
  capabilities: ModelCapabilities;
}

/**
 * A model API the Pi runtime can call (#163). `keyRef` names the key's keychain entry, never the key itself; a
 * local server without a key has none. `baseUrl` defaults to the kind's public API (required for
 * "openai-compatible").
 */
export interface ModelConnection {
  id: string;
  kind: ConnectionKind;
  baseUrl?: string;
  keyRef?: string;
  models: ConnectionModel[];
}

/** Accounts, devices and pairing (#160). */
export const DEVICE_PLATFORMS = ["desktop", "web", "ios", "android", "other"] as const;
export type DevicePlatform = (typeof DEVICE_PLATFORMS)[number];

/** Team roles (#283): one owner; admins invite and remove; members use what's shared. */
export const ROLES = ["owner", "admin", "member"] as const;
export type Role = (typeof ROLES)[number];

export interface Account {
  id: string;
  name: string;
  createdAt: string;
  role: Role;
  /** When they last used the gateway (#398), at most a minute out of date; absent when never seen since. */
  lastActiveAt?: string;
}

/** Who can use a bot, computer, routine, library item or group chat (#284): its owner only, or the whole team. */
export const VISIBILITIES = ["private", "team"] as const;
export type Visibility = (typeof VISIBILITIES)[number];
/** The kinds of things that have an owner. A computer's id is its bot's; a library item's is "botId/itemId". */
export type OwnedKind = "bot" | "computer" | "routine" | "library" | "room";

export interface Sharing {
  /** The owner's account id; null in local mode (no accounts). */
  ownerId: string | null;
  visibility: Visibility;
}

/** A pending invite (#283, #398); the token itself is shown once, when it's made. */
export interface InviteSummary {
  id: string;
  createdAt: string;
  expiresAt: string;
  createdBy: string | null;
  /** The role the person joins with (#398). */
  role: Exclude<Role, "owner">;
  /** The address it was made for, when it was made for one (#398). */
  email?: string;
  /** How it went out: emailed by the gateway, or a link for the inviter to send. */
  sentBy: "email" | "link";
  /** Past its expiry: it can't be used, only revoked (#398). */
  expired: boolean;
}

/** Invites last 1 to 30 days, 7 unless chosen (#398). */
export const INVITE_DAYS = { min: 1, max: 30, default: 7 } as const;

/** A new invite (#283): the link carries the token, shown this once. */
export interface NewInvite {
  invite: InviteSummary;
  token: string;
  url: string;
  /** For an invite by email that couldn't be sent: why, so the link can be sent another way (#398). */
  sendError?: string;
}

/** `POST /team/invites` with `emails` (#398): one invite per address. Without emails it returns one NewInvite. */
export interface NewInvites {
  invites: NewInvite[];
}

/** Team-wide settings (#398), changed by the owner and admins. */
export interface TeamSettings {
  /** Only the owner and admins invite people (default true). Otherwise members may invite members. */
  invitesByAdminsOnly: boolean;
  /** Members change team bots directly instead of proposing changes (default false; #399). */
  membersEditTeamBots: boolean;
  /** The owner's mailbox that sends invites by email; none: invites by email come back as links. */
  inviteMailboxId: string | null;
}

/** `GET /team` (#283, #398). */
export interface TeamState {
  name: string;
  settings: TeamSettings;
  people: Account[];
  /** Pending and expired invites: all of them for owners and admins, otherwise the person's own. */
  invites: InviteSummary[];
}

/** `PUT /team` (#398): what the owner or an admin changes; the invite mailbox is the owner's alone. */
export interface TeamChange {
  name?: string;
  invitesByAdminsOnly?: boolean;
  membersEditTeamBots?: boolean;
  inviteMailboxId?: string | null;
}

/** `POST /team/invites` (#398): addresses, or none for one link; the role and how many days it works. */
export interface InviteRequest {
  emails?: string[];
  role?: Exclude<Role, "owner">;
  expiresInDays?: number;
}

/** Settings › Team (#286): me (null in local mode), everyone, and open invites (for owners and admins). */
export interface TeamView {
  me: Account | null;
  people: Account[];
  invites: InviteSummary[];
  /** The team's name and settings (#398). */
  name?: string;
  settings?: TeamSettings;
}

export interface DeviceSummary {
  id: string;
  label: string;
  platform: DevicePlatform;
  createdAt: string;
  lastSeenAt: string;
  /** The device this request came from. */
  current: boolean;
}

export interface PairingOffer {
  code: string;
  expiresAt: string;
  /** smartyprompts://pair?gateway=<url>&code=<code>, for the QR code. */
  url: string;
}

/** A model for a role (#165): one of a provider's models, with an optional thinking level. */
export interface ModelRef {
  provider: ProviderId;
  model: string;
  thinking?: "off" | "low" | "medium" | "high";
}

/**
 * Model roles (#165): the main model and its fallbacks in order, the approval model (used when approvals are
 * automatic), and the computer-use models (for a main model that can't read images).
 */
export interface ModelRoles {
  main: ModelRef[];
  approval?: ModelRef;
  computerUse?: ModelRef[];
}

export type ApprovalMode = "ask" | "automatic";

/** One action on a bot's screen (#167). */
export type ScreenAction =
  | { kind: "click"; x: number; y: number; button?: "left" | "right" | "middle"; double?: boolean }
  | { kind: "move"; x: number; y: number }
  | { kind: "type"; text: string }
  | { kind: "key"; keys: string }
  | { kind: "scroll"; x: number; y: number; dx: number; dy: number }
  | { kind: "drag"; from: readonly [number, number]; to: readonly [number, number] };

/** A page in the bot's browser (#169): where it is, and as the model reads it. */
export interface RunPage {
  url: string;
  title: string;
}
export interface RunPageSnapshot extends RunPage {
  text: string;
  elements: { ref: number; role: string; name: string; value?: string }[];
}

/**
 * A bot's computer in a cloud sandbox (#170), already bound to the bot: commands and files go through its provider.
 * Paths are relative to the workspace with `/` separators.
 */
export interface RunRemote {
  /** The provider's name, for messages. */
  readonly label: string;
  exec(
    argv: readonly string[],
    opts: { env?: Readonly<Record<string, string>>; timeoutMs: number },
    out: { stdout(chunk: string): void; stderr(chunk: string): void },
    signal: AbortSignal,
  ): Promise<{ exitCode: number | null; timedOut: boolean; aborted: boolean }>;
  read(path: string, signal: AbortSignal): Promise<Uint8Array>;
  write(path: string, data: Uint8Array, signal: AbortSignal): Promise<void>;
  list(path: string, signal: AbortSignal): Promise<{ name: string; kind: "file" | "dir"; size: number }[]>;
}

/** Where a bot's run works when it isn't the computer of #100 (#170): a plain folder, or a cloud sandbox. */
export interface RunPlace {
  /** The workspace folder on this host (for a cloud sandbox, the store's copy of its files). */
  workspaceDir: string;
  remote?: RunRemote;
  /** The cloud sandbox's screen and browser (#170, E2B), when it has a desktop. */
  computer?: RunComputer;
  /** After the run: a cloud sandbox's files are copied back to the store. */
  done(signal: AbortSignal): Promise<void>;
}

/** A run's screen and browser, already bound to the bot's sandbox (#167, #169). */
export interface RunComputer {
  screen?: {
    /** The screen as PNG bytes. */
    screenshot(signal: AbortSignal): Promise<Uint8Array>;
    act(actions: readonly ScreenAction[], signal: AbortSignal): Promise<void>;
  };
  browser?: {
    navigate(url: string, signal: AbortSignal): Promise<RunPage>;
    snapshot(signal: AbortSignal): Promise<RunPageSnapshot>;
    act(
      action: { ref: number; action: "click" | "type" | "press" | "select"; text?: string },
      signal: AbortSignal,
    ): Promise<RunPage>;
  };
}

// ---------- library (#258) ----------

export const LIBRARY_KINDS = ["page", "doc", "file", "app"] as const;
export type LibraryKind = (typeof LIBRARY_KINDS)[number];

/** Something a bot made, backed by a file in its workspace (`path`); the gateway keeps a copy to serve. */
export interface LibraryItem {
  id: string;
  kind: LibraryKind;
  title: string;
  /** The file in the bot's workspace, relative to it. */
  path: string;
  pinned: boolean;
  updatedAt: number;
  /** Set while the person lets this item use the internet (#274). */
  network?: LibraryGrant;
  /** Set while the item has a public link (#274); the link itself is shown once and stored hashed. */
  publicLink?: LibraryGrant;
  /** Set when the bot changed the content and so turned both switches off (#274), until the person allows it again. */
  sharingReset?: { reason: "changed"; at: number };
}

/** A new public link (#274): `reachable` is whether the gateway has a public address others can reach. */
export interface LibraryPublicLink {
  url: string;
  reachable: boolean;
  item: LibraryItem;
}

/** Who turned a Library switch on (an account or device id, or "this computer"), and when. */
export interface LibraryGrant {
  by: string;
  at: number;
}

export interface NewLibraryItem {
  kind: LibraryKind;
  title: string;
  path: string;
  content: string;
}

/** A run's view of its own bot's Library (#258). Throws `Error` with a message for the model on bad input. */
export interface LibraryAccess {
  /** The item as it would be saved (path cleaned), without saving it. */
  check(input: NewLibraryItem): Pick<NewLibraryItem, "kind" | "title" | "path">;
  save(input: NewLibraryItem): LibraryItem;
  list(): LibraryItem[];
}

/** A skill drafted from a screen recording (#261), for the person to review before it is saved. */
export interface SkillDraft {
  /** A slug: lowercase letters, digits and hyphens. */
  name: string;
  description: string;
  steps: string[];
}

/** Which model would see a recording's frames (#261), or why none can. */
export type TeachInfo = { model: string } | { model: null; reason: string };
// ---------- tasks and to-dos (#259) ----------

export const TASK_STATES = ["open", "done", "cancelled"] as const;
export type TaskState = (typeof TASK_STATES)[number];
/** A task is a piece of work; a to-do is a smaller step or a reminder. */
export const TASK_KINDS = ["task", "todo"] as const;
export type TaskKind = (typeof TASK_KINDS)[number];

export interface BotTask {
  id: string;
  kind: TaskKind;
  title: string;
  state: TaskState;
  note?: string;
  createdAt: number;
  updatedAt: number;
}

export interface NewTask {
  title: string;
  kind?: TaskKind;
  note?: string;
}

export interface TaskChange {
  title?: string;
  note?: string;
  state?: TaskState;
}

/** What every client hears when a task changes. */
export interface TaskChanged {
  botId: string;
  task: BotTask;
  removed?: true;
}

/** A run's view of its own bot's tasks (#259). Throws `Error` with a message for the model on bad input. */
export interface TaskAccess {
  add(input: NewTask): BotTask;
  /** `ref` is the task's id or its exact title (any case). */
  update(ref: string, change: TaskChange): BotTask;
  list(): BotTask[];
}

// ---------- subagents (#260) ----------

export interface SubagentResult {
  state: "finished" | "failed" | "interrupted";
  /** The helper's last reply, or what went wrong. */
  summary: string;
}

/** A run's way to start helpers: a child run on the same bot with `tools` only, stopped with this run. */
export interface SubagentAccess {
  run(goal: string, tools: readonly string[], signal: AbortSignal): Promise<SubagentResult>;
}

// ---------- mailboxes (#280) ----------

export const MAILBOX_KINDS = ["imap", "gmail", "outlook"] as const;
export type MailboxKind = (typeof MAILBOX_KINDS)[number];

/** A mailbox a person connected for routines to watch. Its password or token is in the secret store, never here. */
export interface Mailbox {
  id: string;
  /** The person it belongs to: only they see it, and only their routines read it. */
  ownerId: string;
  kind: MailboxKind;
  address: string;
  /** Where the credential is: `mailbox:<id>` (an IMAP password in the secret store) or `connector:<connectorId>`. */
  secretRef: string;
  /** IMAP only. */
  host?: string;
  port?: number;
  username?: string;
  /**
   * IMAP only (#385): where replies are sent, with the same user name and app password. TLS is required: port 465
   * is TLS from the start, any other port must offer STARTTLS. Without it the mailbox can't send.
   */
  smtpHost?: string;
  smtpPort?: number;
  createdAt: number;
  /** The last time it signed in. */
  checkedAt?: number;
}

/**
 * A mailbox as the API shows it. `canSend` is false when it can't send replies (#385): a Google or Microsoft
 * connection signed in before sending was asked for ("Reconnect to allow sending"), or an IMAP mailbox without an
 * SMTP server.
 */
export type PublicMailbox = Omit<Mailbox, "secretRef"> & { canSend?: boolean };

export type NewMailbox =
  | {
      kind: "imap";
      address: string;
      host: string;
      port?: number;
      username?: string;
      password: string;
      smtpHost?: string;
      smtpPort?: number;
    }
  | { kind: "gmail" | "outlook"; connectorId: string };

/** An email as a list shows it. `id` is the source's own id, used to fetch it. */
export interface MailSummary {
  id: string;
  /** The Message-ID header, or the source's id when there's none. */
  messageId: string;
  /** The sender's address, lower case. */
  from: string;
  fromName?: string;
  subject: string;
  /** When it arrived (ms). */
  date: number;
  /**
   * Who it was addressed to (#384): the To, Cc and Delivered-To addresses, lower case. Absent when the source didn't
   * say; the email bridge then reads the whole message to find out.
   */
  to?: string[];
}

export interface MailAttachment {
  name: string;
  size: number;
  contentType: string;
  content: Uint8Array;
}

/** An email, parsed. Everything in it is untrusted input. */
export interface MailMessage extends MailSummary {
  text: string;
  attachments: MailAttachment[];
  /** The HTML part, when there is one (#384): the email bridge converts it when there's no plain text. */
  html?: string;
  /** The Message-ID it answers (#384). */
  inReplyTo?: string;
  /** The thread's Message-IDs, oldest first (#384). */
  references?: string[];
  /** The provider's own thread id (Gmail), for replying in the thread (#385). */
  threadId?: string;
  /**
   * The few headers the email bridge's checks read (#386), by lower-case name, repeated ones joined with a newline:
   * authentication-results, auto-submitted, precedence, list-id.
   */
  headers?: Record<string, string>;
}

// Messaging bridges (Phase 10, #318; more apps in Phase 11, #351): a bot answers in a chat app. The contracts every
// adapter and the bridge core share; docs/specs/318-bridge-core.md and 351-bridge-core-apps.md explain them.

export const BRIDGE_KINDS = ["slack", "telegram", "discord", "teams", "whatsapp", "matrix", "signal", "email"] as const;
export type BridgeKind = (typeof BRIDGE_KINDS)[number];

/** A chat (channel, group or DM) linked to one bot and one of its conversations (FR-MSG-3). */
export interface BridgeLink {
  /** The app's own id for the chat. */
  chatId: string;
  botId: string;
  /** A thread of the bot's main chat (a main-chat message's id); none for the main conversation. */
  threadId?: string;
  /** What the app calls the chat, for the settings screen. */
  chatName?: string;
  linkedAt: number;
  /**
   * When a message last came through a per-thread link (#392), noted at most hourly. Email thread links idle for 30
   * days (by this, else `linkedAt`) are pruned; the thread in the bot's chat stays.
   */
  lastActive?: number;
}

/** A saved bridge (FR-MSG-1). Its tokens are in the secret store under `secretRefs`, never in this record. */
export interface Bridge {
  id: string;
  /** The account that added it; null in local mode (no accounts). */
  ownerId: string | null;
  visibility: Visibility;
  kind: BridgeKind;
  name: string;
  /** The names of its secrets (for example "botToken"); the values are in the secret store. */
  secretRefs: string[];
  /** Platform user ids allowed to talk to it. Empty ignores everyone (FR-MSG-7). */
  allow: string[];
  /**
   * Who an allowed platform user is on the team (#319): platform user id → account id. Each person claims their own
   * id; a run from a claimed id uses that person's memory, vault and apps, any other the owner's.
   */
  people?: Record<string, string>;
  links: BridgeLink[];
  /** Who the app says the bridge is ("@smarty_bot"), from the last credentials check. */
  account?: string;
  /**
   * Plain settings by name, as the adapter's fields ask for them (#351): a homeserver URL, a phone number ID. Never a
   * secret; those are in the secret store.
   */
  config?: Record<string, string>;
  createdAt: number;
}

export interface NewBridge {
  kind: BridgeKind;
  name: string;
  /** Secret values by name, as the adapter asks for them; checked with the app before saving. */
  secrets: Record<string, string>;
  /** Plain settings by name (#351), for apps whose adapter declares them. */
  config?: Record<string, string>;
  allow?: string[];
}

export type BridgeState = "stopped" | "connecting" | "connected" | "retrying" | "failed";

/** How a bridge is doing, for the settings screen. */
export interface BridgeStatus {
  state: BridgeState;
  /** Why it isn't connected, in plain words; never a token. */
  error?: string;
  /** When it tries again (ms), while retrying. */
  retryAt?: number;
  /** Messages, presses and edits dropped because their sender isn't on the allow list. */
  dropped: number;
  /**
   * Something the owner should know while the bridge runs (#351), in plain words: for example why a chat whose
   * window is closed wasn't told a reply is waiting. Cleared when that chat writes again.
   */
  notice?: string;
  /**
   * Email the bridge ignored (#386), newest first, at most 50: from someone not on the allow list, failing the
   * provider's authentication, or an auto-reply. Kept in memory; the mail is left unread in the mailbox.
   */
  ignored?: IgnoredMail[];
}

/** One email an email bridge ignored (#386). */
export interface IgnoredMail {
  from: string;
  subject: string;
  /** When it arrived (ms). */
  at: number;
  reason: "not-allowed" | "failed-auth" | "auto-reply" | "too-many";
}

/** A chat an allowed person wrote in that isn't linked yet (#344): offered in Settings to link in one step. */
export interface RecentChat {
  /** The app's own id for the chat. */
  chatId: string;
  /** What the app calls the chat, if it said (or the adapter's `chatInfo` found, #351). */
  chatName?: string;
  /** The chat is end-to-end encrypted and the bridge can't read it (#351): shown as unsupported. */
  encrypted?: boolean;
  /** Who wrote there last, as the app names them. */
  userName?: string;
  /** When they last wrote (ms). */
  lastSeen: number;
}

/** A bridge as the routes return it: never a secret value. */
export interface PublicBridge extends Bridge {
  status: BridgeStatus;
  /**
   * Unlinked chats allowed people wrote in since the gateway started, newest first (#344). Only the bridge's owner
   * gets them; kept in memory, so a restart forgets them.
   */
  recentChats?: RecentChat[];
  /**
   * Where the app posts to this bridge (#351): `<GATEWAY_PUBLIC_URL>/bridges/:id/:kind/webhook`, for apps that call
   * the gateway, when a public URL is set. Shown to copy into the app's settings.
   */
  webhookUrl?: string;
}

/** One field of a bridge's add form (#351), declared by its app's adapter factory. */
export interface BridgeField {
  /** The secret's or setting's name, as the adapter reads it ("accessToken", "homeserver"). */
  name: string;
  label: string;
  /** Kept in the secret store and never shown again; otherwise a plain setting in `Bridge.config`. */
  secret: boolean;
  /** Must be filled in; an optional one left empty is left out. */
  required: boolean;
  /** A short hint or example under the field. */
  hint?: string;
  /** Used when a plain setting is left empty. */
  default?: string;
}

/** A kind of app as GET /bridges/apps describes it (#351), so the add dialog needs no per-app code for fields. */
export interface BridgeApp {
  kind: BridgeKind;
  fields: BridgeField[];
  /** It receives at `/bridges/:id/:kind/webhook`, so it needs a public https GATEWAY_PUBLIC_URL. */
  webhook: boolean;
  /** Why it can't be added on this gateway (#357), in plain words: a webhook app without an https public URL. */
  unavailable?: string;
}

/** What the core asks an adapter about a chat (#351); cached 24 hours per bridge. */
export interface ChatInfo {
  /** What the app calls the chat: a channel's or room's name, or the other person's name for a DM. */
  name?: string;
  /** The chat is end-to-end encrypted, which the bridge can't read. */
  encrypted?: boolean;
}

/** A request to the shared webhook route `/bridges/:id/:kind/webhook` (#351), as the adapter gets it. */
export interface WebhookRequest {
  method: "GET" | "POST";
  /** Header names in lower case; repeated headers joined with ", ". */
  headers: Readonly<Record<string, string>>;
  /** The query string's parameters (the first of each name). */
  query: Readonly<Record<string, string>>;
  /** The raw body, unparsed, so a signature over it can be checked. Empty for GET. */
  body: Uint8Array;
}

/** The adapter's answer: JSON `body`, or plain `text` (a verification challenge echoed back). */
export interface WebhookAnswer {
  status: number;
  body?: unknown;
  text?: string;
}

/** Who sent a bridged message, in the app's own terms (#320); kept on the user entry, never used for access. */
export interface BridgeSender {
  bridgeId: string;
  kind: BridgeKind;
  /** The app's id for the person. */
  userId: string;
  userName?: string;
  /** The chat it came from, and the thread its reply goes in: a resumed run's reply goes back there (#372). */
  chatId?: string;
  replyThread?: string;
}

/** A file attached to an inbound message; the adapter fetches it only when asked (#320). */
export interface BridgeFile {
  id: string;
  name: string;
  size: number;
  contentType?: string;
}

/** A message the bridge posted, to edit later. */
export interface MessageRef {
  chatId: string;
  id: string;
}

/** What an adapter hands the core. Every id is the app's own; `id` is unique per event and used for dedupe. */
export type BridgeEvent =
  /** The connection is up: the core resets its backoff. */
  | { kind: "ready" }
  | {
      kind: "message";
      id: string;
      chatId: string;
      userId: string;
      userName?: string;
      chatName?: string;
      text: string;
      files?: BridgeFile[];
      /** The app's thread the message is in, if any; replies go there. */
      replyThread?: string;
      at: number;
    }
  /** A message edited: `id` is unique per edit (for example "<messageId>@<editTime>"). */
  | { kind: "edit"; id: string; messageId: string; chatId: string; userId: string; text: string; at: number }
  | { kind: "delete"; id: string; messageId: string; chatId: string; userId?: string; at: number }
  /** A button pressed; `payload` is the short opaque id the core put on it (#321). */
  | { kind: "button"; id: string; chatId: string; userId: string; payload: string; message?: MessageRef; at: number };

/** An event from a person (every kind but "ready"). */
export type BridgeInput = Exclude<BridgeEvent, { kind: "ready" }>;

export interface OutButton {
  label: string;
  /** A short opaque id; the core maps it back (#321). */
  payload: string;
  style?: "primary" | "danger";
}

/** A message to post. `text` is Markdown; the adapter converts it to the app's markup (#320). */
export interface OutMessage {
  text: string;
  buttons?: OutButton[];
  /** Files in the bot's workspace to upload with it. */
  files?: { name: string; path: string }[];
  /** The app's thread to post in. */
  replyThread?: string;
}

/** What an app allows, so the core can split and pace replies. */
export interface BridgeLimits {
  /** The longest message text, in characters. */
  textLength: number;
  /** The shortest time between edits of one message (ms). */
  editIntervalMs: number;
  /** False when the app or chat can't edit messages: replies are posted once, when done. */
  canEdit: boolean;
  /** The largest file the app accepts (bytes). */
  fileBytes: number;
  /**
   * The most buttons one message may carry (#351); 0 when the app has none. Absent: no limit the core needs to know.
   * A message whose buttons don't fit is sent without them; approval cards keep their `approve N` / `deny N` line.
   */
  buttons?: number;
  /** The longest button label, in characters (#351). Absent: no limit. */
  buttonTitle?: number;
}

/** A proposal's state (#399): waiting, applied, or dropped. */
export const PROPOSAL_STATUSES = ["pending", "approved", "rejected"] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

/** The change a proposal would make (#399): the bot route and body a direct edit would have sent. */
export interface ProposalChange {
  method: string;
  /** The route after /bots/:id ("" for the bot itself, "routines/abc", "sandbox", "memory/promote"). */
  path: string;
  body: Record<string, unknown>;
}

/** A member's change to a team bot (#399), waiting for the bot's owner or an admin. */
export interface Proposal {
  id: string;
  botId: string;
  /** The proposer's account id. */
  by: string;
  change: ProposalChange;
  createdAt: number;
  status: ProposalStatus;
  decidedBy?: string;
  decidedAt?: number;
}
