// Typed client for the gateway's HTTP API, with token auth. No Node APIs, so any JavaScript runtime can use it;
// the desktop app runs it in its main process, which keeps the token out of the renderer.

import type { SearchResult } from "../../../server/src/search.ts";
import type { UsageSummary } from "../../../server/src/usage.ts";
import type {
  Account,
  ApprovalDecision,
  ApprovalMode,
  AvatarColor,
  AvatarShape,
  BotComputerStatus,
  BotTask,
  BotVoice,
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
  InviteSummary,
  LibraryItem,
  LibraryPublicLink,
  LocalStatus,
  Memory,
  MemoryChange,
  MemoryList,
  ModelRoles,
  NewBot,
  NewBridge,
  NewConnector,
  NewInvite,
  NewInvites,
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
  TeamState,
  TeamView,
  TranscriptEntry,
  VaultDetails,
  VaultInput,
  VaultItem,
  Visibility,
} from "../../contracts/src/index.ts";
import { type ActivityOptions, type SubscribeOptions, subscribeActivity, subscribeTranscript } from "./subscribe.ts";

export interface GatewayClientOptions {
  baseUrl: string;
  token?: string;
  fetch?: typeof fetch;
}

/** Where bots' computers can run (#170); a key's state, never the key. */
export interface SandboxOptionView {
  id: string;
  label: string;
  needsKey: boolean;
  hasKey: boolean;
}
export interface SandboxList {
  default: string;
  providers: SandboxOptionView[];
}

export interface VoiceOption {
  id: string;
  name: string;
  language?: string;
  description?: string;
}
export interface VoiceList {
  provider: string;
  voices: VoiceOption[];
}
export interface VoiceLanguage {
  code: string;
  name: string;
}
export interface VoiceTurnResult {
  text: string;
  entryId: string;
}
/** The account's voice settings (#36); `openai.configured` says whether its key is saved (never the key). */
export interface VoiceSettingsView {
  provider: "local" | "openai";
  whisperUrl: string;
  piperUrl: string;
  openai: { configured: boolean };
}
export type EngineCheck = { ok: true } | { ok: false; error: string };
export interface VoiceCheck {
  whisper: EngineCheck;
  piper: EngineCheck;
}

export interface SpokenAudio {
  data: Uint8Array;
  mimeType: string;
}

export type BotPatch = Partial<
  Pick<PublicBot, "name" | "provider" | "model" | "baseUrl" | "pinned" | "hidden"> & {
    avatar: { shape: AvatarShape; color: AvatarColor };
    /** Makes this bot the main one. */
    main: true;
    /** How the bot sounds and listens (#36); null goes back to the defaults. */
    voice: BotVoice | null;
    /** The bot's own model roles over the account's (#165); null goes back to the account's. */
    roles: Partial<ModelRoles> | null;
    /** The bot's own approval mode; null goes back to the account's. */
    approvals: ApprovalMode | null;
  }
>;

/** The account's model roles and approval mode (#165). */
export interface AccountRoles {
  roles: Partial<ModelRoles>;
  approvals: ApprovalMode;
}

/** GET /usage. */
export type UsageReport = UsageSummary;

/** Where a connected app comes from (#171-#173). */
export type IntegrationSource =
  | "builtin"
  | "mcp"
  | "openapi"
  | "graphql"
  | "composio"
  | "pipedream"
  | "google"
  | "microsoft";
/** Tool groups of a Google or Microsoft connection (#289, #290). */
export type OwnAppGroup = "mail" | "calendar" | "files";
export type ApiAuthScheme = "none" | "bearer" | "header" | "query";

/** One app in the combined catalog (#291): the same app from several sources is one entry with an offer each. */
export interface IntegrationCatalogEntry {
  /** The app's key across sources. */
  key: string;
  name: string;
  description: string;
  category: string;
  /** Where it can be connected from, preferred first: the source and the app's id there. */
  offers: { source: IntegrationSource; id: string }[];
}

export interface IntegrationCatalog {
  apps: IntegrationCatalogEntry[];
  /** The categories that have apps, for the filter. */
  categories: string[];
}

/** What to connect: an API by its URL and key, or a catalog app by its slug. */
export type IntegrationApp =
  | {
      provider: "openapi" | "graphql";
      url: string;
      baseUrl?: string;
      auth?: { scheme: ApiAuthScheme; name?: string };
      secret?: string;
    }
  | { provider: "composio" | "pipedream"; appId: string }
  /** Google or Microsoft with the person's own OAuth app: its client ID (and Google's secret), and the groups. */
  | { provider: "google" | "microsoft"; clientId: string; clientSecret?: string; groups: OwnAppGroup[] };

/** What connecting needs next: nothing, a browser sign-in, or a form. */
export type ConnectStepView =
  | { kind: "done"; connection: { provider: IntegrationSource; id: string } }
  | { kind: "oauth"; connection: { provider: IntegrationSource; id: string }; url: string }
  | {
      kind: "form";
      connection: { provider: IntegrationSource; id: string };
      fields: { name: string; label: string; secret: boolean }[];
    };

export interface IntegrationConnection {
  id: string;
  provider: IntegrationSource;
  name: string;
  url?: string;
  app?: string;
  tools?: number;
  /** Google and Microsoft: the groups asked for, the signed-in address, and whether the sign-in is there. */
  groups?: OwnAppGroup[];
  account?: string;
  signedIn?: boolean;
  /** Which bots may use it; null for every bot. */
  bots: string[] | null;
  /** Shared with the team (#309): team members' runs may use it; otherwise only the team owner's. */
  shared?: boolean;
}

export interface IntegrationSources {
  sources: IntegrationSource[];
  composio: { configured: boolean };
  pipedream: { configured: boolean };
  /** Where Google and Microsoft sign-ins come back (to register in the person's app), and which offer a code (#306). */
  signIn?: {
    redirects: Partial<Record<"google" | "microsoft", string>>;
    deviceCode: ("google" | "microsoft")[];
  };
}

/** A device-code sign-in (#306): the code to type and where. */
export interface DeviceSignInView {
  userCode: string;
  verificationUri: string;
  expiresAt: number;
}

export interface DeviceSignInStatusView {
  status: "none" | "waiting" | "done" | "failed";
  message?: string;
}

export interface PipedreamKeys {
  clientId: string;
  clientSecret: string;
  projectId: string;
  environment: "development" | "production";
}

export type ProviderTest = { ok: true; models: string[] } | { ok: false; error: string };

/** The gateway answered with an error status. `message` is the gateway's own explanation. */
/** What a team bot's change says when it became a proposal (#399, #402): the gateway answered 202 {proposal}. */
export const PROPOSED = "Proposed, waiting for review.";

export class GatewayError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export class GatewayClient {
  readonly baseUrl: string;
  private readonly token: string | undefined;
  private readonly fetchFn: typeof fetch;

  constructor(opts: GatewayClientOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, "");
    this.token = opts.token;
    this.fetchFn = opts.fetch ?? fetch;
  }

  /** True when the gateway answers and accepts the token; false when it isn't (yet) answering properly. */
  async health(signal?: AbortSignal): Promise<boolean> {
    try {
      await this.request("GET", "/health", undefined, signal);
      return true;
    } catch (err) {
      // A refused token won't fix itself by waiting: say so instead of reporting "not up yet".
      if (err instanceof GatewayError && (err.status === 401 || err.status === 403)) throw err;
      return false;
    }
  }

  listBots(): Promise<PublicBot[]> {
    return this.request("GET", "/bots");
  }

  updateBot(botId: string, patch: BotPatch): Promise<PublicBot> {
    return this.request("PATCH", `/bots/${enc(botId)}`, patch);
  }

  /** Creates a bot on the main bot's model. */
  createBot(input: NewBot): Promise<PublicBot> {
    return this.request("POST", "/bots", input);
  }

  /** Deletes the bot with its transcript and computer. Refused (409) for the main bot or while it's running. */
  async deleteBot(botId: string): Promise<void> {
    await this.request("DELETE", `/bots/${enc(botId)}`);
  }

  transcript(botId: string, since = -1): Promise<TranscriptEntry[]> {
    return this.request("GET", `/bots/${enc(botId)}/transcript?since=${since}`);
  }

  /**
   * Sends a message and returns the id of the user entry it became. `clientNonce` comes back on that entry, so a
   * pending local copy can be matched to it (the id covers gateways that don't echo nonces). With `threadId` (a
   * main-chat message's id) it goes in that message's thread.
   */
  async sendMessage(
    botId: string,
    text: string,
    clientNonce?: string,
    threadId?: string,
    cardKinds?: readonly CardKind[],
  ): Promise<string> {
    const res = await this.request<{ entryId?: unknown }>("POST", `/bots/${enc(botId)}/messages`, {
      text,
      ...(clientNonce ? { clientNonce } : {}),
      ...(threadId ? { threadId } : {}),
      ...(cardKinds?.length ? { cardKinds } : {}),
    });
    return typeof res?.entryId === "string" ? res.entryId : "";
  }

  /** Resumes a reply the app cut off (#22), in the same conversation. */
  async resumeRun(botId: string, runId: string, cardKinds?: readonly CardKind[]): Promise<void> {
    await this.request("POST", `/bots/${enc(botId)}/runs/${enc(runId)}/resume`, cardKinds?.length ? { cardKinds } : {});
  }

  /** Starts the bot's conversation over. The old one stays in the transcript. Refused (409) while it's working. */
  async startFresh(botId: string): Promise<void> {
    await this.request("POST", `/bots/${enc(botId)}/fresh`, {});
  }

  /** Adds or removes one of the user's reactions on a message; returns its reactions now. */
  async react(botId: string, entryId: string, emoji: string, on: boolean): Promise<string[]> {
    const res = await this.request<{ reactions?: unknown }>(
      "POST",
      `/bots/${enc(botId)}/entries/${enc(entryId)}/reactions`,
      { emoji, on },
    );
    return Array.isArray(res?.reactions) ? res.reactions.filter((r): r is string => typeof r === "string") : [];
  }

  /** Rates a bot message (null clears the rating). */
  async rate(botId: string, entryId: string, vote: Feedback | null): Promise<void> {
    await this.request("POST", `/bots/${enc(botId)}/entries/${enc(entryId)}/feedback`, { vote });
  }

  /** Rolls the conversation back to before one of the user's messages. Returns that message's text. */
  async rollBack(botId: string, entryId: string): Promise<string> {
    const res = await this.request<{ text?: unknown }>("POST", `/bots/${enc(botId)}/rollback`, { entryId });
    return typeof res?.text === "string" ? res.text : "";
  }

  async interrupt(botId: string): Promise<void> {
    await this.request("POST", `/bots/${enc(botId)}/interrupt`, {});
  }

  async answerApproval(botId: string, entryId: string, decision: ApprovalDecision): Promise<void> {
    await this.request("POST", `/bots/${enc(botId)}/approvals/${enc(entryId)}`, decision);
  }

  /** Answers a card; refused (400) with the reason when the answer doesn't fit it. */
  async answerCard(botId: string, entryId: string, answer: CardAnswerIn): Promise<void> {
    await this.request("POST", `/bots/${enc(botId)}/cards/${enc(entryId)}`, { answer });
  }

  async answerChoice(botId: string, entryId: string, answer: string): Promise<void> {
    await this.request("POST", `/bots/${enc(botId)}/choices/${enc(entryId)}`, { answer });
  }

  /** Each bot's latest message, and the messages that contain `q` (#23). */
  search(q: string): Promise<SearchResult> {
    return this.request("GET", `/search?q=${enc(q)}`);
  }

  /** Connected apps (#34): every one, with its status and tools. */
  listConnectors(): Promise<PublicConnector[]> {
    return this.request("GET", "/connectors");
  }

  connectorCatalog(): Promise<CatalogEntry[]> {
    return this.request("GET", "/connectors/catalog");
  }

  addConnector(input: NewConnector): Promise<PublicConnector> {
    return this.request("POST", "/connectors", input);
  }

  updateConnector(id: string, change: ConnectorChange): Promise<PublicConnector> {
    return this.request("PATCH", `/connectors/${enc(id)}`, change);
  }

  async removeConnector(id: string): Promise<void> {
    await this.request("DELETE", `/connectors/${enc(id)}`);
  }

  refreshConnector(id: string): Promise<PublicConnector> {
    return this.request("POST", `/connectors/${enc(id)}/refresh`, {});
  }

  /** Starts signing in: the URL to open in the browser, or ready when no sign-in was needed. */
  signInConnector(id: string): Promise<{ authorizeUrl: string } | { ready: true }> {
    return this.request("POST", `/connectors/${enc(id)}/sign-in`, {});
  }

  signOutConnector(id: string): Promise<PublicConnector> {
    return this.request("POST", `/connectors/${enc(id)}/sign-out`, {});
  }

  /** The vault (#35): every item, as lists show it. No answer ever holds a password, card number or code. */
  listVault(): Promise<VaultItem[]> {
    return this.request("GET", "/vault");
  }

  /** One item with the private details its edit dialog shows. */
  vaultItem(id: string): Promise<{ item: VaultItem; details: VaultDetails }> {
    return this.request("GET", `/vault/${enc(id)}`);
  }

  addVaultItem(input: VaultInput): Promise<VaultItem> {
    return this.request("POST", "/vault", input);
  }

  updateVaultItem(id: string, input: VaultInput): Promise<VaultItem> {
    return this.request("PUT", `/vault/${enc(id)}`, input);
  }

  async removeVaultItem(id: string): Promise<void> {
    await this.request("DELETE", `/vault/${enc(id)}`);
  }

  /** Messaging bridges (#318): tokens go out only in addBridge; no answer holds one. */
  listBridges(): Promise<PublicBridge[]> {
    return this.request("GET", "/bridges");
  }

  /** Checks the credentials with the app first. */
  addBridge(input: NewBridge): Promise<PublicBridge> {
    return this.request("POST", "/bridges", input);
  }

  updateBridge(id: string, change: { name?: string; allow?: string[] }): Promise<PublicBridge> {
    return this.request("PATCH", `/bridges/${enc(id)}`, change);
  }

  /** Shares a bridge with the team, or stops (issue 339). The gateway lets only its owner. */
  setBridgeShared(id: string, shared: boolean): Promise<PublicBridge> {
    return this.request("PATCH", `/bridges/${enc(id)}`, { visibility: shared ? "team" : "private" });
  }

  checkBridge(id: string): Promise<PublicBridge> {
    return this.request("POST", `/bridges/${enc(id)}/check`, {});
  }

  async removeBridge(id: string): Promise<void> {
    await this.request("DELETE", `/bridges/${enc(id)}`);
  }

  linkBridgeChat(
    id: string,
    chatId: string,
    link: { botId: string; threadId?: string; chatName?: string },
  ): Promise<PublicBridge> {
    return this.request("PUT", `/bridges/${enc(id)}/links/${enc(chatId)}`, link);
  }

  unlinkBridgeChat(id: string, chatId: string): Promise<PublicBridge> {
    return this.request("DELETE", `/bridges/${enc(id)}/links/${enc(chatId)}`);
  }

  /** The apps this gateway can bridge, with their add form's fields (#351). */
  listBridgeApps(): Promise<BridgeApp[]> {
    return this.request("GET", "/bridges/apps");
  }

  /** Signal (#357): the gateway asks signal-cli for a link QR code, from the server URL and number being added. */
  linkSignal(config: Record<string, string>): Promise<{ qr: string }> {
    return this.request("POST", "/bridges/apps/signal/link", { config });
  }

  /** Mailboxes (#280): none of these answers holds a password or token. */
  listMailboxes(): Promise<PublicMailbox[]> {
    return this.request("GET", "/mailboxes");
  }

  /** Signs in first; the gateway answers within about 20 s. */
  addMailbox(input: NewMailbox): Promise<PublicMailbox> {
    return this.request("POST", "/mailboxes", input);
  }

  checkMailbox(id: string): Promise<PublicMailbox> {
    return this.request("POST", `/mailboxes/${enc(id)}/check`, {});
  }

  /** Sets or clears an IMAP mailbox's SMTP server (#387). */
  setMailboxSmtp(id: string, smtp: { smtpHost: string; smtpPort?: number }): Promise<PublicMailbox> {
    return this.request("PATCH", `/mailboxes/${enc(id)}`, smtp);
  }

  async removeMailbox(id: string): Promise<void> {
    await this.request("DELETE", `/mailboxes/${enc(id)}`);
  }

  /** Group chats (#37). A room's chat reads and streams like a bot's, under /rooms/:id. */
  listRooms(): Promise<PublicRoom[]> {
    return this.request("GET", "/rooms");
  }

  createRoom(input: NewRoom): Promise<PublicRoom> {
    return this.request("POST", "/rooms", input);
  }

  updateRoom(id: string, change: RoomChange): Promise<PublicRoom> {
    return this.request("PATCH", `/rooms/${enc(id)}`, change);
  }

  async deleteRoom(id: string): Promise<void> {
    await this.request("DELETE", `/rooms/${enc(id)}`);
  }

  roomTranscript(id: string, since = -1): Promise<TranscriptEntry[]> {
    return this.request("GET", `/rooms/${enc(id)}/transcript?since=${since}`);
  }

  sendRoomMessage(
    id: string,
    text: string,
    clientNonce?: string,
    cardKinds?: readonly CardKind[],
  ): Promise<{ entryId: string }> {
    return this.request("POST", `/rooms/${enc(id)}/messages`, {
      text,
      ...(clientNonce ? { clientNonce } : {}),
      ...(cardKinds ? { cardKinds } : {}),
    });
  }

  async interruptRoom(id: string): Promise<void> {
    await this.request("POST", `/rooms/${enc(id)}/interrupt`, {});
  }

  async answerRoomApproval(id: string, entryId: string, decision: ApprovalDecision): Promise<void> {
    await this.request(
      "POST",
      `/rooms/${enc(id)}/approvals/${enc(entryId)}`,
      decision.allow ? { allow: true } : { allow: false, reason: decision.reason },
    );
  }

  async answerRoomChoice(id: string, entryId: string, answer: string): Promise<void> {
    await this.request("POST", `/rooms/${enc(id)}/choices/${enc(entryId)}`, { answer });
  }

  async answerRoomCard(id: string, entryId: string, answer: CardAnswerIn): Promise<void> {
    await this.request("POST", `/rooms/${enc(id)}/cards/${enc(entryId)}`, { answer });
  }

  /** One bot's routines (#33), or every bot's without `botId`. */
  listRoutines(botId?: string): Promise<PublicRoutine[]> {
    return this.request("GET", botId === undefined ? "/routines" : `/bots/${enc(botId)}/routines`);
  }

  createRoutine(botId: string, input: NewRoutine): Promise<PublicRoutine> {
    return this.request("POST", `/bots/${enc(botId)}/routines`, input);
  }

  updateRoutine(botId: string, routineId: string, change: RoutineChange): Promise<PublicRoutine> {
    return this.request("PATCH", `/bots/${enc(botId)}/routines/${enc(routineId)}`, change);
  }

  async deleteRoutine(botId: string, routineId: string): Promise<void> {
    await this.request("DELETE", `/bots/${enc(botId)}/routines/${enc(routineId)}`);
  }

  /** Run now: starts the routine's run in its bot's chat. */
  async runRoutine(botId: string, routineId: string): Promise<void> {
    await this.request("POST", `/bots/${enc(botId)}/routines/${enc(routineId)}/run`, {});
  }

  /** A bot's Library items (#258), pinned first. */
  listLibrary(botId: string): Promise<LibraryItem[]> {
    return this.request("GET", `/bots/${enc(botId)}/library`);
  }

  pinLibraryItem(botId: string, itemId: string, pinned: boolean): Promise<LibraryItem> {
    return this.request("PATCH", `/bots/${enc(botId)}/library/${enc(itemId)}`, { pinned });
  }

  /** The link that opens the item for anyone signed in on this gateway: a path when it has no public address. */
  shareLibraryItem(botId: string, itemId: string): Promise<{ url: string; reachable?: boolean }> {
    return this.request("GET", `/bots/${enc(botId)}/library/${enc(itemId)}/share`);
  }

  /** Lets the item use the internet, or stops it (#274). */
  setLibraryNetwork(botId: string, itemId: string, on: boolean): Promise<LibraryItem> {
    return this.request("PATCH", `/bots/${enc(botId)}/library/${enc(itemId)}`, { network: on });
  }

  /** A new public link for the item (#274), made absolute; it is shown only this once. */
  async makeLibraryPublic(botId: string, itemId: string): Promise<LibraryPublicLink> {
    const made = await this.request<LibraryPublicLink>("POST", `/bots/${enc(botId)}/library/${enc(itemId)}/public`, {});
    return { ...made, url: new URL(made.url, this.baseUrl).toString() };
  }

  /** Ends the item's public link at once. */
  revokeLibraryPublic(botId: string, itemId: string): Promise<LibraryItem> {
    return this.request("DELETE", `/bots/${enc(botId)}/library/${enc(itemId)}/public`);
  }

  /** The item's content as text, to show in a sandboxed frame. */
  async libraryContent(botId: string, itemId: string): Promise<string> {
    const res = await this.fetchFn(`${this.baseUrl}/library/${enc(botId)}/${enc(itemId)}`, {
      headers: this.token ? { authorization: `Bearer ${this.token}` } : {},
    });
    const text = await res.text();
    if (!res.ok) throw new GatewayError(res.status, errorMessage(res.status, text));
    return text;
  }

  /** A view link (#263) for a page or app: the absolute URL the viewer's frame loads, good for a few minutes. */
  async viewLibraryItem(botId: string, itemId: string): Promise<string> {
    const { path } = await this.request<{ path: string }>(
      "POST",
      `/bots/${enc(botId)}/library/${enc(itemId)}/view`,
      {},
    );
    return new URL(path, this.baseUrl).toString();
  }

  /** A bot's tasks and to-dos (#259), open first. */
  listTasks(botId: string): Promise<BotTask[]> {
    return this.request("GET", `/bots/${enc(botId)}/tasks`);
  }

  setTaskState(botId: string, taskId: string, state: TaskState): Promise<BotTask> {
    return this.request("PATCH", `/bots/${enc(botId)}/tasks/${enc(taskId)}`, { state });
  }

  /** Every memory (#256) and the bots whose memory is off. */
  listMemories(): Promise<MemoryList> {
    return this.request("GET", "/memory");
  }

  updateMemory(id: string, change: MemoryChange): Promise<Memory> {
    return this.request("PATCH", `/memory/${enc(id)}`, change);
  }

  async deleteMemory(id: string): Promise<void> {
    await this.request("DELETE", `/memory/${enc(id)}`);
  }

  async setBotMemory(botId: string, enabled: boolean): Promise<void> {
    await this.request("PUT", `/memory/bots/${enc(botId)}`, { enabled });
  }

  /** The team (#283): me and the people. A gateway without accounts has no team: me is null and nobody is listed. */
  async team(): Promise<TeamView> {
    const who = await this.request<{ account: Account | null }>("GET", "/auth/me").catch((err: unknown) => {
      // A gateway without accounts set up answers 404 here: that's local mode.
      if (err instanceof GatewayError && err.status === 404) return { account: null };
      throw err;
    });
    const team = await this.request<Partial<TeamState> & { people: Account[]; invites: InviteSummary[] }>(
      "GET",
      "/team",
    ).catch((err: unknown): Partial<TeamState> & { people: Account[]; invites: InviteSummary[] } => {
      if (err instanceof GatewayError && err.status === 404) return { people: [], invites: [] };
      throw err;
    });
    // The app that launched the gateway (its launch token) has no account but acts as the team's owner.
    const me = who.account ?? team.people.find((p) => p.role === "owner") ?? null;
    if (!me) return { me: null, people: [], invites: [] };
    return {
      me,
      people: team.people,
      invites: team.invites,
      ...(team.name !== undefined ? { name: team.name } : {}),
      ...(team.settings ? { settings: team.settings } : {}),
    };
  }

  createInvite(): Promise<NewInvite> {
    return this.request("POST", "/team/invites");
  }

  /** Invites (#398): with addresses, one each (the gateway emails them when it can); without, one link. */
  async invite(request: InviteRequest): Promise<NewInvite[]> {
    const made = await this.request<NewInvite | NewInvites>("POST", "/team/invites", request);
    return "invites" in made ? made.invites : [made];
  }

  updateTeam(change: TeamChange): Promise<{ name: string; settings: TeamSettings }> {
    return this.request("PUT", "/team", change);
  }

  transferOwnership(userId: string): Promise<Account> {
    return this.request("POST", "/team/owner", { userId });
  }

  async revokeInvite(id: string): Promise<void> {
    await this.request("DELETE", `/team/invites/${enc(id)}`);
  }

  /** A fresh link for a pending invite (#412): only hashes are kept, so the old link stops working. */
  inviteLink(id: string): Promise<NewInvite> {
    return this.request("POST", `/team/invites/${enc(id)}/link`, {});
  }

  async removePerson(id: string): Promise<void> {
    await this.request("DELETE", `/team/people/${enc(id)}`);
  }

  setPersonRole(id: string, role: Role): Promise<Account> {
    return this.request("PUT", `/team/people/${enc(id)}/role`, { role });
  }

  /** A bot's secret names, never values (#412): for its owner, to pick which to keep. */
  async botSecretNames(botId: string): Promise<string[]> {
    return (await this.request<{ names: string[] }>("GET", `/bots/${enc(botId)}/secrets`)).names;
  }

  /** Team bots (#399): the bot's owner adds it to the team, keeping all, none or some of its secrets (#412). */
  addBotToTeam(botId: string, keepSecrets: boolean | string[]): Promise<PublicBot> {
    return this.request("POST", `/bots/${enc(botId)}/team`, { keepSecrets });
  }

  /** A team bot's proposals: all of them for its owner and admins, a member's own otherwise. */
  listProposals(botId: string): Promise<Proposal[]> {
    return this.request("GET", `/bots/${enc(botId)}/proposals`);
  }

  /** Approves or rejects a proposal. Approving answers with the applied route's answer, which isn't needed here. */
  async decideProposal(botId: string, proposalId: string, decision: "approve" | "reject"): Promise<void> {
    await this.request("POST", `/bots/${enc(botId)}/proposals/${enc(proposalId)}`, { decision });
  }

  /** Team memory (#400): the person's facts with a team bot become the team's (a member's is proposed). */
  async promoteMemories(botId: string, factIds: string[]): Promise<Memory[]> {
    const { memories } = await this.request<{ memories: Memory[] }>("POST", `/bots/${enc(botId)}/memory/promote`, {
      factIds,
    });
    return memories;
  }

  async teamMemories(botId: string): Promise<Memory[]> {
    const { memories } = await this.request<{ memories: Memory[] }>("GET", `/bots/${enc(botId)}/memory?scope=team`);
    return memories;
  }

  async demoteMemories(botId: string, factIds: string[]): Promise<Memory[]> {
    const { memories } = await this.request<{ memories: Memory[] }>("POST", `/bots/${enc(botId)}/memory/demote`, {
      factIds,
    });
    return memories;
  }

  async deleteTeamMemory(botId: string, factId: string): Promise<void> {
    await this.request("DELETE", `/bots/${enc(botId)}/memory/${enc(factId)}`);
  }

  /** Sharing (#284): only the bot's owner may. */
  setBotSharing(botId: string, visibility: Visibility): Promise<Sharing> {
    return this.request("PUT", `/bots/${enc(botId)}/sharing`, { visibility });
  }

  setComputerSharing(botId: string, visibility: Visibility): Promise<Sharing> {
    return this.request("PUT", `/bots/${enc(botId)}/computer/sharing`, { visibility });
  }

  /** The skills every bot shares (#257). */
  listSkills(): Promise<SkillSummary[]> {
    return this.request("GET", "/skills");
  }

  getSkill(slug: string): Promise<Skill> {
    return this.request("GET", `/skills/${enc(slug)}`);
  }

  updateSkill(slug: string, draft: SkillInput): Promise<Skill> {
    return this.request("PUT", `/skills/${enc(slug)}`, draft);
  }

  async deleteSkill(slug: string): Promise<void> {
    await this.request("DELETE", `/skills/${enc(slug)}`);
  }

  /** A bot's computer for the panel: a folder, or a container's state and, when awake, its desktop (#106). */
  botComputer(botId: string): Promise<BotComputerStatus> {
    return this.request("GET", `/bots/${enc(botId)}/computer`);
  }

  /** The live view is open: the bot's computer isn't idle (#29). */
  async touchBotComputer(botId: string): Promise<void> {
    await this.request("POST", `/bots/${enc(botId)}/computer/touch`, {});
  }

  /** Whether the user's own computer is connected to this gateway, and which (#30). */
  localStatus(): Promise<LocalStatus> {
    return this.request("GET", "/local/status");
  }

  /** Which sources of apps this gateway has, and whether the optional catalogs have keys. */
  integrationSources(): Promise<IntegrationSources> {
    return this.request("GET", "/integrations/sources");
  }

  integrationCatalog(query: string, category?: string): Promise<IntegrationCatalog> {
    const q = new URLSearchParams();
    if (query.trim()) q.set("q", query.trim());
    if (category) q.set("category", category);
    const s = q.toString();
    return this.request("GET", `/integrations/catalog${s ? `?${s}` : ""}`);
  }

  async integrationConnections(): Promise<IntegrationConnection[]> {
    return (await this.request<{ connections: IntegrationConnection[] }>("GET", "/integrations/connections"))
      .connections;
  }

  connectIntegration(app: IntegrationApp, account: string): Promise<ConnectStepView> {
    return this.request("POST", "/integrations/connect", { app, account });
  }

  removeIntegration(provider: IntegrationSource, id: string): Promise<void> {
    return this.request(
      "DELETE",
      `/integrations/connections/${encodeURIComponent(provider)}/${encodeURIComponent(id)}`,
    );
  }

  /** A new sign-in URL for a Google or Microsoft connection whose sign-in ran out. */
  startDeviceSignIn(provider: "google" | "microsoft", id: string): Promise<DeviceSignInView> {
    return this.request(
      "POST",
      `/integrations/connections/${encodeURIComponent(provider)}/${encodeURIComponent(id)}/device-sign-in`,
    );
  }

  deviceSignInStatus(provider: "google" | "microsoft", id: string): Promise<DeviceSignInStatusView> {
    return this.request(
      "GET",
      `/integrations/connections/${encodeURIComponent(provider)}/${encodeURIComponent(id)}/device-sign-in`,
    );
  }

  signInIntegrationAgain(provider: "google" | "microsoft", id: string): Promise<ConnectStepView> {
    return this.request(
      "POST",
      `/integrations/connections/${encodeURIComponent(provider)}/${encodeURIComponent(id)}/sign-in`,
    );
  }

  async setIntegrationBots(provider: IntegrationSource, id: string, bots: string[] | null): Promise<string[] | null> {
    const path = `/integrations/connections/${encodeURIComponent(provider)}/${encodeURIComponent(id)}/bots`;
    return (await this.request<{ bots: string[] | null }>("PUT", path, { bots })).bots;
  }

  /** Shares a gateway-wide connection with the team, or stops (#309). Owners and admins only. */
  async setIntegrationShared(provider: IntegrationSource, id: string, shared: boolean): Promise<boolean> {
    const path = `/integrations/connections/${encodeURIComponent(provider)}/${encodeURIComponent(id)}/shared`;
    return (await this.request<{ shared: boolean }>("PUT", path, { shared })).shared;
  }

  async setComposioKey(key: string): Promise<void> {
    await this.request("PUT", "/integrations/keys/composio", { key });
  }

  async setPipedreamKeys(keys: PipedreamKeys): Promise<void> {
    await this.request("PUT", "/integrations/keys/pipedream", keys);
  }

  removeIntegrationKey(which: "composio" | "pipedream"): Promise<void> {
    return this.request("DELETE", `/integrations/keys/${which}`);
  }

  /** Where bots' computers can run, and which vendors have keys (#170). */
  sandboxes(): Promise<SandboxList> {
    return this.request("GET", "/sandboxes");
  }

  setSandboxKey(vendor: string, key: string): Promise<void> {
    return this.request("PUT", `/sandboxes/${enc(vendor)}/key`, { key });
  }

  removeSandboxKey(vendor: string): Promise<void> {
    return this.request("DELETE", `/sandboxes/${enc(vendor)}/key`);
  }

  /** Teach a task (#261): which model would see a recording's frames, or why none can. */
  teachInfo(botId: string): Promise<TeachInfo> {
    return this.request("GET", `/bots/${enc(botId)}/teach`);
  }

  /** Sends a recording's sampled frames to be drafted into a skill. Nothing is kept on the gateway. */
  teachDraft(
    botId: string,
    frames: Uint8Array[],
    mimeType: string,
    seconds: number,
    note?: string,
    signal?: AbortSignal,
  ): Promise<{ draft: SkillDraft; model: string }> {
    return this.request(
      "POST",
      `/bots/${enc(botId)}/teach/draft`,
      { frames: frames.map(toBase64), mimeType, seconds, ...(note ? { note } : {}) },
      signal,
    );
  }

  /** Saves a reviewed skill for every bot. */
  teachSave(botId: string, skill: SkillDraft): Promise<{ name: string }> {
    return this.request("POST", `/bots/${enc(botId)}/teach/save`, skill);
  }

  /** The provider a bot's computer runs on (#170). */
  async botSandbox(botId: string): Promise<string> {
    return (await this.request<{ provider: string }>("GET", `/bots/${enc(botId)}/sandbox`)).provider;
  }

  /** Moves a bot's computer (and its files) to another provider; can take minutes. */
  async setBotSandbox(botId: string, provider: string): Promise<string> {
    return (await this.request<{ provider: string }>("PUT", `/bots/${enc(botId)}/sandbox`, { provider })).provider;
  }

  voiceSettings(): Promise<VoiceSettingsView> {
    return this.request("GET", "/voice/settings");
  }

  /** Saves a change; answers with the settings now (without `openai`, which the next read gives). */
  setVoiceSettings(change: {
    provider?: "local" | "openai";
    whisperUrl?: string;
    piperUrl?: string;
  }): Promise<unknown> {
    return this.request("PUT", "/voice/settings", change);
  }

  /** Whether each local engine answers at these addresses (or the saved ones). */
  checkVoice(addresses: { whisperUrl?: string; piperUrl?: string }): Promise<VoiceCheck> {
    return this.request("POST", "/voice/check", addresses);
  }

  async setVoiceKey(key: string): Promise<void> {
    await this.request("PUT", "/voice/keys/openai", { key });
  }

  removeVoiceKey(): Promise<void> {
    return this.request("DELETE", "/voice/keys/openai");
  }

  /** The current speech provider's voices (#36). */
  voiceVoices(): Promise<VoiceList> {
    return this.request("GET", "/voice/voices");
  }

  /** The languages to listen for, Auto-detect first (#36). */
  async voiceLanguages(): Promise<VoiceLanguage[]> {
    return (await this.request<{ languages: VoiceLanguage[] }>("GET", "/voice/languages")).languages;
  }

  /** Speech to text (#36). */
  async transcribe(audio: Uint8Array, mimeType: string, language?: string): Promise<{ text: string }> {
    const q = language ? `?language=${enc(language)}` : "";
    return this.audioRequest(`/voice/transcribe${q}`, audio, mimeType);
  }

  /** A voice turn (#36): the audio is transcribed and sent as a normal message. */
  async voiceTurn(botId: string, audio: Uint8Array, mimeType: string, language?: string): Promise<VoiceTurnResult> {
    const q = language ? `?language=${enc(language)}` : "";
    return this.audioRequest(`/bots/${enc(botId)}/voice${q}`, audio, mimeType);
  }

  /** Text to speech (#36), the whole audio once it has arrived. */
  async speak(text: string, botId?: string, voice?: string, speed?: number): Promise<SpokenAudio> {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    const body = { text, ...(botId ? { botId } : {}), ...(voice ? { voice } : {}), ...(speed ? { speed } : {}) };
    const res = await this.fetchFn(`${this.baseUrl}/voice/speak`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new GatewayError(res.status, errorMessage(res.status, await res.text()));
    return { data: new Uint8Array(await res.arrayBuffer()), mimeType: res.headers.get("content-type") ?? "audio/wav" };
  }

  private async audioRequest<T>(path: string, audio: Uint8Array, mimeType: string): Promise<T> {
    const headers: Record<string, string> = { "content-type": mimeType };
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    const res = await this.fetchFn(`${this.baseUrl}${path}`, { method: "POST", headers, body: new Uint8Array(audio) });
    const text = await res.text();
    if (!res.ok) throw new GatewayError(res.status, errorMessage(res.status, text));
    return JSON.parse(text) as T;
  }

  /** The account's model roles and approval mode (#165). */
  modelRoles(): Promise<AccountRoles> {
    return this.request("GET", "/models/roles");
  }

  /** Changes them; roles null clears them. Returns what's saved. */
  setModelRoles(change: { roles?: Partial<ModelRoles> | null; approvals?: ApprovalMode }): Promise<AccountRoles> {
    return this.request("PUT", "/models/roles", change);
  }

  /** How long an idle computer waits before it sleeps (#29). */
  computerSettings(): Promise<ComputerSettings> {
    return this.request("GET", "/computer/settings");
  }

  setComputerSettings(settings: ComputerSettings): Promise<ComputerSettings> {
    return this.request("PUT", "/computer/settings", settings);
  }

  /** Gateway-wide switches, such as resuming work after a restart (#369). */
  gatewaySettings(): Promise<GatewaySettings> {
    return this.request("GET", "/gateway/settings");
  }

  /** Saves a change (owner and admins only on a team); answers with the settings now. */
  setGatewaySettings(change: Partial<GatewaySettings>): Promise<GatewaySettings> {
    return this.request("PUT", "/gateway/settings", change);
  }

  /** Wakes a bot's computer (making it if need be) and returns its desktop. */
  wakeBotComputer(botId: string): Promise<BotComputerStatus> {
    return this.request("POST", `/bots/${enc(botId)}/computer/wake`, {});
  }

  /** Which kind of computer bots get: their own containers, or plain folders and why (#100). */
  computerStatus(): Promise<ComputerStatus> {
    return this.request("GET", "/computer");
  }

  /** Token and cost totals per day and per bot for the last `days` days (7, 30 or 90). */
  usage(days: number): Promise<UsageReport> {
    return this.request("GET", `/usage?days=${days}`);
  }

  listProviders(): Promise<ProviderSummary[]> {
    return this.request("GET", "/providers");
  }

  async listModels(provider: ProviderId): Promise<string[]> {
    const { models } = await this.request<{ models: string[] }>("GET", `/providers/${enc(provider)}/models`);
    return models;
  }

  /** Lists the provider's models as a test. `cached` accepts a recent list (the model picker opening). */
  testProvider(provider: ProviderId, baseUrl?: string, cached?: boolean): Promise<ProviderTest> {
    return this.request("POST", `/providers/${enc(provider)}/test`, {
      ...(baseUrl ? { baseUrl } : {}),
      ...(cached ? { cached: true } : {}),
    });
  }

  async setKey(provider: ProviderId, key: string): Promise<void> {
    await this.request("PUT", `/providers/${enc(provider)}/key`, { key });
  }

  async deleteKey(provider: ProviderId): Promise<void> {
    await this.request("DELETE", `/providers/${enc(provider)}/key`);
  }

  /** Streams a bot's transcript until the signal aborts. See subscribeTranscript. */
  subscribe(botId: string, opts: Omit<SubscribeOptions, "token" | "fetch">): Promise<void> {
    return subscribeTranscript(this.baseUrl, botId, { ...opts, token: this.token, fetch: this.fetchFn });
  }

  /** Streams every bot's activity (running or not) until the signal aborts. See subscribeActivity. */
  activity(opts: Omit<ActivityOptions, "token" | "fetch">): Promise<void> {
    return subscribeActivity(this.baseUrl, { ...opts, token: this.token, fetch: this.fetchFn });
  }

  private async request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const headers: Record<string, string> = {};
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await this.fetchFn(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
    const text = await res.text();
    if (!res.ok) throw new GatewayError(res.status, errorMessage(res.status, text));
    const parsed: unknown = text ? JSON.parse(text) : undefined;
    // A member's change to a team bot is kept as a proposal, not made (#399): no caller may read it as done.
    if (res.status === 202 && parsed && typeof parsed === "object" && "proposal" in parsed) {
      throw new GatewayError(202, PROPOSED);
    }
    return parsed as T;
  }
}

const enc = encodeURIComponent;

/** Bytes as base64, in chunks small enough for String.fromCharCode, in the browser and in Node alike. */
export function toBase64(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

function errorMessage(status: number, text: string): string {
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === "object" && "error" in parsed && typeof parsed.error === "string") {
      return parsed.error;
    }
  } catch {
    // Not JSON (a proxy's error page, say): fall through to the status.
  }
  return `The gateway answered ${status}`;
}
