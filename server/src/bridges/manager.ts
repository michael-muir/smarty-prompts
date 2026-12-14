// The bridge core (#318): starts each saved bridge's adapter, reconnects with backoff, drops repeats and people not
// on the allow list, routes messages through links, and paces what goes out. Only the sink talks to the gateway.
// For more apps (#351): holds replies for chats whose window is closed, caches chat names, and hands webhook
// requests to the running adapter.

import type { ResumedRun } from "../gateway.ts";
import type {
  Bridge,
  BridgeApp,
  BridgeEvent,
  BridgeFile,
  BridgeInput,
  BridgeKind,
  BridgeLimits,
  BridgeLink,
  BridgeStatus,
  ChatInfo,
  IgnoredMail,
  MessageRef,
  NewBridge,
  OutMessage,
  PublicBridge,
  RecentChat,
  WebhookAnswer,
  WebhookRequest,
} from "../types.ts";
import {
  type AdapterFactory,
  type AdapterHost,
  type BridgeAdapter,
  BridgeAuthError,
  BridgeError,
  fieldsOf,
  RetryAfterError,
  WindowClosedError,
} from "./adapter.ts";
import { onAllowList } from "./allow.ts";
import { Backoff, type BackoffOptions, sleep } from "./backoff.ts";
import { Dedupe } from "./dedupe.ts";
import { ANY_CHAT, type Named, route, type Target } from "./links.ts";
import { senderOf } from "./people.ts";
import { type BridgeStore, BridgeStoreError } from "./store.ts";

/** What a reply goes through: the bridge's paced outbound queue, into the chat the message came from. */
export interface Replier {
  send(message: OutMessage): Promise<MessageRef>;
  edit(ref: MessageRef, message: OutMessage): Promise<void>;
  /** Fetches a file of the message (#320); undefined when the app's adapter can't. */
  download?(file: BridgeFile): Promise<Uint8Array>;
  limits: BridgeLimits;
  /** Fires when the bridge stops. */
  signal: AbortSignal;
}

/** A message for one bot, after dedupe, the allow list and routing. */
export interface Delivery {
  bridge: Bridge;
  link: BridgeLink;
  target: Target;
  event: Extract<BridgeInput, { kind: "message" }>;
  reply: Replier;
  /**
   * Who sent it on the team (#319): the account the platform user claimed, else the bridge's owner. The run uses
   * their memory, vault and apps. Undefined in local mode.
   */
  authorId?: string;
}

/** Where routed traffic goes: the gateway, through code that alone writes transcript entries. */
export interface BridgeSink {
  /** The bots a bridge may route to: those its owner can see. */
  visibleBots(bridge: Bridge): Named[];
  /** Hands a message to a bot. Resolves once accepted (a run started, or a reply sent saying why not). */
  message(d: Delivery): Promise<void>;
  /** Button presses, edits and deletes from allowed people (#321 approvals). Ignored when not given. */
  input?(bridge: Bridge, event: Exclude<BridgeInput, { kind: "message" }>, reply: Replier): Promise<void>;
  /**
   * A resumed run whose message came through this bridge (#372): streams it to its chat. `replyTo` gives the
   * chat's replier, or undefined when the chat isn't linked any more.
   */
  resumed?(
    bridge: Bridge,
    run: ResumedRun,
    replyTo: (chatId: string, replyThread?: string) => Replier | undefined,
  ): void;
}

export const NOT_LINKED = "This chat isn't linked to a bot yet. Link it in Settings › Bridges.";
/** Tries of one outbound call the app rate-limited, before giving up. */
export const SEND_TRIES = 4;
/** Ignored emails listed in a bridge's status (#386); the oldest goes first. */
export const MAX_IGNORED = 50;
/** Unlinked chats remembered per bridge (#344); the oldest goes first. */
export const MAX_RECENT_CHATS = 10;
const MAX_RECENT_NAME = 60;
/** A chat's name from `chatInfo` is asked again after this long (#351, FR-MSG2-7)… */
export const CHAT_INFO_TTL_MS = 24 * 60 * 60 * 1000;
/** …and a failed lookup no sooner than this. */
export const CHAT_INFO_RETRY_MS = 60 * 60 * 1000;
/** Chats whose names are cached per bridge; the oldest lookup goes first. */
const MAX_CHAT_INFO = 1000;
/** Messages held per chat while its window is closed (#351); past this the oldest is dropped (logged). */
export const MAX_HELD = 50;
/** Held messages remembered after delivery, so a later edit of one reaches the posted message. */
const MAX_HELD_REFS = 500;
/** The id prefix of a held message's ref: never an app's own id. */
export const HELD_PREFIX = "held:";

/** One chat's messages waiting for its window to open (#351). */
interface HeldChat {
  items: { id: string; message: OutMessage }[];
  /** The adapter was asked to tell the chat (once per closed window). */
  noticed: boolean;
}

/** A cached `chatInfo` answer (#351). */
interface NameEntry {
  info?: ChatInfo;
  /** When it was asked last (ms). */
  at: number;
  failed?: boolean;
  pending?: boolean;
}

interface Running {
  controller: AbortController;
  done: Promise<void>;
  adapter?: BridgeAdapter;
  status: BridgeStatus;
  dedupe: Dedupe;
  /** Chats already told they aren't linked. */
  told: Set<string>;
  /** The tail of the outbound queue: calls go one at a time. */
  outbound: Promise<unknown>;
  /** The app's rate limit: no call before this time (ms). */
  notBefore: number;
  /** The tail of each chat's inbound queue: one chat's messages are handled in order. */
  chats: Map<string, Promise<void>>;
  /** Chats whose window is closed, with what waits for them (#351). In memory: a restart loses them. */
  held: Map<string, HeldChat>;
  /** Held messages since delivered: their held id → the app's ref. */
  heldRefs: Map<string, MessageRef>;
  heldCount: number;
}

/** How often idle email thread links are pruned (#392). */
export const PRUNE_EVERY_MS = 24 * 60 * 60 * 1000;

export interface ManagerOptions {
  store: BridgeStore;
  factories: readonly AdapterFactory[];
  sink: BridgeSink;
  backoff?: BackoffOptions;
  now?: () => number;
  /** Whether an account is still on the team (#319); a claim by someone who left is dropped. Default: yes. */
  isMember?: (accountId: string) => boolean;
  /** GATEWAY_PUBLIC_URL, for adapters and webhook URLs (#351). */
  publicUrl?: string;
}

export class BridgeManager {
  private readonly store: BridgeStore;
  private readonly factories: Map<string, AdapterFactory>;
  private readonly sink: BridgeSink;
  private readonly backoffOpts: BackoffOptions;
  private readonly now: () => number;
  private readonly isMember: (accountId: string) => boolean;
  private readonly running = new Map<string, Running>();
  // Kept across restarts of one bridge, so a reconnect after a credentials check still drops repeats.
  private readonly dedupes = new Map<string, Dedupe>();
  private readonly dropped = new Map<string, number>();
  // Unlinked chats allowed people wrote in (#344), by bridge then chat. In memory: they are only a shortcut.
  private readonly recent = new Map<string, Map<string, RecentChat>>();
  // What each bridge's adapter said its chats are called (#351), by bridge then chat. Kept across reconnects.
  private readonly names = new Map<string, Map<string, NameEntry>>();
  private readonly publicUrl: string | undefined;
  private pruneTimer: ReturnType<typeof setInterval> | undefined;
  // Email an email bridge ignored (#386), newest first. In memory, kept across reconnects.
  private readonly ignoredMail = new Map<string, IgnoredMail[]>();

  constructor(opts: ManagerOptions) {
    this.store = opts.store;
    this.factories = new Map(opts.factories.map((f) => [f.kind, f]));
    this.sink = opts.sink;
    this.backoffOpts = opts.backoff ?? {};
    this.now = opts.now ?? Date.now;
    this.isMember = opts.isMember ?? (() => true);
    this.publicUrl = opts.publicUrl?.replace(/\/+$/, "") || undefined;
  }

  /** The kinds of app this gateway can bridge, with their add form's fields (#351). */
  /** A link QR code as a data: URL (#357), or undefined when this gateway's app of that kind can't make one. */
  async linkQr(kind: string, config: Record<string, string>, signal: AbortSignal): Promise<string | undefined> {
    const f = this.factories.get(kind);
    if (!f?.linkQr) return undefined;
    const png = await f.linkQr(config, signal);
    return `data:image/png;base64,${Buffer.from(png).toString("base64")}`;
  }

  apps(): BridgeApp[] {
    // The app posts to the gateway, so without a public https address it can't reach it (#357).
    const reachable = this.publicUrl?.startsWith("https://") === true;
    return [...this.factories.values()].map((f) => ({
      kind: f.kind,
      fields: fieldsOf(f),
      webhook: f.webhook === true,
      ...(f.webhook && !reachable
        ? {
            unavailable: `${LABELS[f.kind]} needs this gateway reachable over HTTPS: set GATEWAY_PUBLIC_URL to an https:// address.`,
          }
        : {}),
    }));
  }

  /**
   * A request to `/bridges/:id/:kind/webhook` (#351): handed raw to the bridge's adapter while it's connected. No
   * gateway token is asked for; the adapter checks the app's signature. A bridge that is reconnecting answers 503,
   * which the apps retry.
   */
  async webhook(id: string, kind: string, req: WebhookRequest): Promise<WebhookAnswer> {
    const bridge = this.store.get(id);
    if (!bridge || bridge.kind !== kind) return { status: 404, body: { error: "There's no such bridge." } };
    const r = this.running.get(id);
    const adapter = r?.adapter;
    if (!r || !adapter?.webhook || r.status.state !== "connected" || r.controller.signal.aborted)
      return { status: 503, body: { error: "This bridge isn't running." } };
    try {
      return await adapter.webhook(req);
    } catch (err) {
      console.error(`Bridge ${id} couldn't handle a webhook:`, err instanceof Error ? err.message : err);
      return { status: 500, body: { error: "The bridge couldn't handle that." } };
    }
  }

  /** Whether bridges of this kind can be added here yet. */
  supports(kind: string): boolean {
    return this.factories.has(kind);
  }

  /** Starts every saved bridge, and prunes idle email thread links now and daily (#392). */
  startAll(): void {
    this.prune();
    if (!this.pruneTimer) {
      this.pruneTimer = setInterval(() => this.prune(), PRUNE_EVERY_MS);
      this.pruneTimer.unref();
    }
    for (const b of this.store.list()) this.start(b.id);
  }

  /** Removes email thread links idle for 30 days (#392). Logged, never thrown: a failed write can't stop bridges. */
  prune(): number {
    try {
      const n = this.store.pruneIdleThreads(this.now());
      if (n > 0) console.log(`Removed ${n} email thread link${n === 1 ? "" : "s"} idle for 30 days.`);
      return n;
    } catch (err) {
      console.error("Couldn't prune idle email thread links:", err instanceof Error ? err.message : err);
      return 0;
    }
  }

  /** Stops every bridge; resolves once each connection has closed. */
  async stopAll(): Promise<void> {
    if (this.pruneTimer) clearInterval(this.pruneTimer);
    this.pruneTimer = undefined;
    await Promise.all([...this.running.keys()].map((id) => this.stop(id)));
  }

  status(id: string): BridgeStatus {
    const s = this.running.get(id)?.status ?? { state: "stopped", dropped: this.dropped.get(id) ?? 0 };
    const ignored = this.ignoredMail.get(id);
    return ignored?.length ? { ...s, ignored: [...ignored] } : s;
  }

  view(b: Bridge): PublicBridge {
    const factory = this.factories.get(b.kind);
    // Links show the app's current name for their chat when it's known (#351), else the one saved with the link.
    const links = b.links.map((l) => {
      const name = this.chatName(b.id, l.chatId);
      return name ? { ...l, chatName: name } : l;
    });
    return {
      ...b,
      links,
      status: this.status(b.id),
      recentChats: this.recentChats(b),
      ...(factory?.webhook && this.publicUrl ? { webhookUrl: webhookUrl(this.publicUrl, b) } : {}),
    };
  }

  /** The bridge's unlinked chats that allowed people wrote in, newest first; linked ones drop out. */
  recentChats(b: Bridge): RecentChat[] {
    const linked = new Set(b.links.map((l) => l.chatId));
    for (const l of b.links) this.lookup(b.id, l.chatId);
    return [...(this.recent.get(b.id)?.values() ?? [])]
      .filter((c) => !linked.has(c.chatId))
      .map((c) => {
        this.lookup(b.id, c.chatId);
        const info = this.names.get(b.id)?.get(c.chatId)?.info;
        const chatName = shortName(info?.name) ?? c.chatName;
        return {
          ...c,
          ...(chatName ? { chatName } : {}),
          ...(info?.encrypted ? { encrypted: true } : {}),
        };
      })
      .sort((x, y) => y.lastSeen - x.lastSeen);
  }

  /** Checks the credentials with the app, then saves and starts the bridge (FR-MSG-1). */
  async add(input: NewBridge, ownerId: string | null, signal: AbortSignal): Promise<Bridge> {
    const factory = this.factory(input.kind);
    const secrets = pickSecrets(factory, input.secrets);
    const config = pickConfig(factory, input.config ?? {});
    const { account } = await checked(factory, secrets, signal, config, ownerId);
    const bridge = this.store.create({ ...input, secrets, config }, ownerId, account);
    this.start(bridge.id);
    return bridge;
  }

  /**
   * Checks the saved credentials again, or new ones (then saved), and restarts the bridge. New `config` (#351)
   * replaces the plain settings.
   */
  async check(
    id: string,
    signal: AbortSignal,
    secrets?: Readonly<Record<string, string>>,
    config?: Readonly<Record<string, string>>,
  ): Promise<Bridge> {
    const bridge = this.need(id);
    const factory = this.factory(bridge.kind);
    const saved = this.store.secretsOf(id);
    const values = secrets ? pickSecrets(factory, secrets, saved) : saved;
    const settings = pickConfig(factory, config ?? bridge.config ?? {});
    const { account } = await checked(factory, values, signal, settings, bridge.ownerId);
    const next = this.store.setSecrets(id, secrets ? values : {}, account, config ? settings : undefined);
    await this.stop(id);
    this.start(id);
    return next;
  }

  async remove(id: string): Promise<void> {
    this.need(id);
    await this.stop(id);
    this.store.remove(id);
    this.dedupes.delete(id);
    this.dropped.delete(id);
    this.recent.delete(id);
    this.names.delete(id);
    this.ignoredMail.delete(id);
  }

  /** The app's limits for a running bridge. */
  limits(id: string): BridgeLimits | undefined {
    return this.running.get(id)?.adapter?.limits;
  }

  /**
   * Posts a message through the bridge's paced queue (FR-MSG-9: retry-after honoured). Buttons that don't fit the
   * app's limits are left off (#351). In a chat whose window is closed the message is held, and the ref returned
   * stands for it until it's delivered.
   */
  async send(id: string, chatId: string, message: OutMessage): Promise<MessageRef> {
    const r = this.running.get(id);
    const m = fitButtons(message, r?.adapter?.limits);
    // Behind messages already waiting, so the chat gets them in order.
    if (r?.held.has(chatId)) return this.hold(id, r, chatId, m);
    try {
      return await this.outbound(id, (a, signal) => a.send(chatId, m, signal));
    } catch (err) {
      if (!(err instanceof WindowClosedError) || !r || r.controller.signal.aborted) throw err;
      return this.hold(id, r, chatId, m);
    }
  }

  /** Edits a posted message; one still held is changed before it goes out (#351). */
  async edit(id: string, ref: MessageRef, message: OutMessage): Promise<void> {
    const r = this.running.get(id);
    const m = fitButtons(message, r?.adapter?.limits);
    let target = ref;
    if (ref.id.startsWith(HELD_PREFIX)) {
      const posted = r?.heldRefs.get(ref.id);
      if (!posted) {
        const item = r?.held.get(ref.chatId)?.items.find((i) => i.id === ref.id);
        // Dropped from a full queue, or the bridge restarted: there's nothing left to change.
        if (item) item.message = m;
        return;
      }
      target = posted;
    }
    try {
      await this.outbound(id, (a, signal) => a.edit(target, m, signal));
    } catch (err) {
      if (!(err instanceof WindowClosedError) || !r || r.controller.signal.aborted) throw err;
      // The change can't reach the chat now: it goes out as a new message once the chat writes again.
      await this.hold(id, r, ref.chatId, m);
    }
  }

  /** Keeps a message for a chat whose window is closed, and has the adapter tell the chat once (#351). */
  private hold(id: string, r: Running, chatId: string, message: OutMessage): MessageRef {
    let chat = r.held.get(chatId);
    if (!chat) {
      chat = { items: [], noticed: false };
      r.held.set(chatId, chat);
    }
    r.heldCount += 1;
    const heldId = `${HELD_PREFIX}${r.heldCount}`;
    chat.items.push({ id: heldId, message });
    if (chat.items.length > MAX_HELD) {
      chat.items.shift();
      console.warn(`Bridge ${id}: too many replies waiting for a chat; the oldest was dropped.`);
    }
    if (!chat.noticed) {
      chat.noticed = true;
      const adapter = r.adapter;
      if (adapter?.windowNotice) {
        this.outbound(id, (a, signal) => (a.windowNotice ? a.windowNotice(chatId, signal) : Promise.resolve())).catch(
          (err: unknown) => {
            if (r.controller.signal.aborted) return;
            const why = err instanceof BridgeError ? err.message : "The app refused the notice.";
            r.status = { ...r.status, notice: why };
            console.warn(`Bridge ${id} couldn't tell a chat a reply is waiting: ${why}`);
          },
        );
      }
    }
    return { chatId, id: heldId };
  }

  /**
   * The chat wrote again, so its window is open: what waited goes out first, in order (#351). The adapter must have
   * noted the inbound message before handing it over. Messages held meanwhile join the end of the queue.
   */
  private async release(id: string, r: Running, chatId: string): Promise<void> {
    const chat = r.held.get(chatId);
    if (!chat) return;
    // Told once per closed window: if it closes again while these go out, the chat is told again.
    chat.noticed = true;
    if (r.status.notice) {
      const { notice: _n, ...status } = r.status;
      r.status = status;
    }
    try {
      for (let item = chat.items.shift(); item; item = chat.items.shift()) {
        const message = item.message;
        try {
          const ref = await this.outbound(id, (a, signal) => a.send(chatId, message, signal));
          r.heldRefs.set(item.id, ref);
          for (const old of r.heldRefs.keys()) {
            if (r.heldRefs.size <= MAX_HELD_REFS) break;
            r.heldRefs.delete(old);
          }
        } catch (err) {
          if (r.controller.signal.aborted) return;
          if (err instanceof WindowClosedError) {
            // Still closed: keep it and the rest for the next message, and tell the chat again then.
            chat.items.unshift(item);
            chat.noticed = false;
            return;
          }
          console.warn(`Bridge ${id} couldn't deliver a waiting reply:`, err instanceof Error ? err.message : err);
        }
      }
    } finally {
      if (chat.items.length === 0 && r.held.get(chatId) === chat) r.held.delete(chatId);
    }
  }

  /** Whether a chat has replies waiting for its window to open (#351). */
  holding(id: string, chatId: string): number {
    return this.running.get(id)?.held.get(chatId)?.items.length ?? 0;
  }

  /** What the adapter said a chat is called (#351), made safe to show; undefined until a lookup answered. */
  chatName(id: string, chatId: string): string | undefined {
    return shortName(this.names.get(id)?.get(chatId)?.info?.name);
  }

  /**
   * Asks the adapter what a chat is called, unless the answer is fresh (24 h) or a failure recent (1 h). Runs in the
   * background through the paced queue; the next view shows the name.
   */
  private lookup(id: string, chatId: string): void {
    const r = this.running.get(id);
    if (!r?.adapter?.chatInfo || r.status.state !== "connected") return;
    let chats = this.names.get(id);
    if (!chats) {
      chats = new Map();
      this.names.set(id, chats);
    }
    const before = chats.get(chatId);
    const now = this.now();
    if (before?.pending) return;
    if (before && now - before.at < (before.failed ? CHAT_INFO_RETRY_MS : CHAT_INFO_TTL_MS)) return;
    const entry: NameEntry = { ...(before?.info ? { info: before.info } : {}), at: now, pending: true };
    chats.delete(chatId);
    chats.set(chatId, entry);
    for (const old of chats.keys()) {
      if (chats.size <= MAX_CHAT_INFO) break;
      chats.delete(old);
    }
    this.outbound(id, (a, signal) => {
      if (!a.chatInfo) throw new BridgeError("This app can't name chats.");
      return a.chatInfo(chatId, signal);
    }).then(
      (info) => {
        entry.pending = false;
        entry.at = this.now();
        entry.info = {
          ...(shortName(info.name) ? { name: shortName(info.name) } : {}),
          ...(info.encrypted ? { encrypted: true } : {}),
        };
      },
      (err: unknown) => {
        entry.pending = false;
        entry.failed = true;
        entry.at = this.now();
        if (r.controller.signal.aborted) return;
        // Only our own errors are known to hold no token.
        console.warn(`Bridge ${id} couldn't look up a chat's name:`, err instanceof BridgeError ? err.message : "");
      },
    );
  }

  /**
   * A run resumed after a restart whose message came through a bridge (#372, FR-RUN-6): its reply goes back to that
   * chat, if the bridge runs and the chat is still linked. Called before the run writes anything.
   */
  followResumed(run: ResumedRun): void {
    const id = run.via.bridgeId;
    const r = this.running.get(id);
    const bridge = this.store.get(id);
    if (!r || !bridge || !this.sink.resumed) return;
    this.sink.resumed(bridge, run, (chatId, replyThread) =>
      bridge.links.some((l) => l.chatId === chatId || l.chatId === ANY_CHAT)
        ? this.replier(id, r, chatId, replyThread)
        : undefined,
    );
  }

  /** Starts a bridge's connection loop; a running one is left alone. */
  start(id: string): void {
    if (this.running.has(id) || !this.store.get(id)) return;
    let dedupe = this.dedupes.get(id);
    if (!dedupe) {
      dedupe = new Dedupe({ now: this.now });
      this.dedupes.set(id, dedupe);
    }
    const controller = new AbortController();
    const r: Running = {
      controller,
      done: Promise.resolve(),
      status: { state: "connecting", dropped: this.dropped.get(id) ?? 0 },
      dedupe,
      told: new Set(),
      outbound: Promise.resolve(),
      notBefore: 0,
      chats: new Map(),
      held: new Map(),
      heldRefs: new Map(),
      heldCount: 0,
    };
    this.running.set(id, r);
    r.done = this.loop(id, r).catch((err: unknown) => {
      console.error(`Bridge ${id} stopped unexpectedly:`, err instanceof Error ? err.message : err);
      r.status = { ...r.status, state: "failed", error: "The bridge stopped unexpectedly." };
    });
  }

  /** Stops a bridge; resolves once its connection has closed. */
  async stop(id: string): Promise<void> {
    const r = this.running.get(id);
    if (!r) return;
    r.controller.abort(new Error("The bridge was stopped."));
    await r.done;
    this.dropped.set(id, r.status.dropped);
    if (this.running.get(id) === r) this.running.delete(id);
  }

  private async loop(id: string, r: Running): Promise<void> {
    const signal = r.controller.signal;
    const backoff = new Backoff(this.backoffOpts);
    while (!signal.aborted) {
      const bridge = this.store.get(id);
      if (!bridge) break;
      if (!this.factories.has(bridge.kind)) {
        r.status = { state: "failed", error: `${label(bridge.kind)} bridges aren't available yet.`, dropped: 0 };
        return;
      }
      let secrets: Record<string, string> = {};
      let retryAfter: number | undefined;
      let error: string;
      try {
        const factory = this.factory(bridge.kind);
        secrets = this.store.secretsOf(id);
        const adapter = factory.create(bridge, secrets, this.host(id));
        r.adapter = adapter;
        r.status = { state: "connecting", dropped: r.status.dropped };
        await adapter.connect(signal, (event) => this.onEvent(id, r, backoff, event));
        if (signal.aborted) break;
        error = "The app closed the connection.";
      } catch (err) {
        if (signal.aborted) break;
        const message = redact(err instanceof Error ? err.message : String(err), secrets);
        if (err instanceof BridgeAuthError || err instanceof BridgeStoreError) {
          r.status = { state: "failed", error: message, dropped: r.status.dropped };
          console.warn(`Bridge ${id} stopped: ${message}`);
          return;
        }
        if (err instanceof RetryAfterError) retryAfter = err.retryAfterMs;
        // Our own errors are written for people; anything else may be a library's, so it's only logged.
        error = err instanceof BridgeError ? message : "The connection dropped.";
        console.warn(`Bridge ${id} (${bridge.kind}) connection failed: ${message}`);
      }
      const delay = backoff.next(retryAfter);
      r.status = { state: "retrying", error, retryAt: this.now() + delay, dropped: r.status.dropped };
      try {
        await sleep(delay, signal);
      } catch {
        break;
      }
    }
    r.status = { state: "stopped", dropped: r.status.dropped };
  }

  private onEvent(id: string, r: Running, backoff: Backoff, event: BridgeEvent): void {
    if (r.controller.signal.aborted) return;
    if (event.kind === "ready") {
      backoff.reset();
      r.status = { state: "connected", dropped: r.status.dropped };
      return;
    }
    if (!r.dedupe.first(`${event.kind}:${event.chatId}:${event.id}`)) return;
    const bridge = this.store.get(id);
    if (!bridge) return;
    // FR-MSG-7/8: before any bot or model sees it. Someone who claimed an id and then left the team is nobody.
    if (!this.allowed(bridge, event.userId)) {
      r.status = { ...r.status, dropped: r.status.dropped + 1 };
      return;
    }
    // A per-thread link in use isn't pruned (#392).
    if (event.kind === "message") this.store.touch(id, event.chatId, this.now());
    // Stamped as it arrives, not when its chat's queue gets to it.
    if (event.kind === "message" && !bridge.links.some((l) => l.chatId === event.chatId || l.chatId === ANY_CHAT)) {
      this.remember(id, event);
    }
    // One chat's events in order; chats don't wait for each other.
    const prev = r.chats.get(event.chatId) ?? Promise.resolve();
    const next = prev
      .then(() => this.handle(bridge, r, event))
      .catch((err: unknown) => {
        console.error(`Bridge ${id} couldn't handle a ${event.kind}:`, err instanceof Error ? err.message : err);
      });
    r.chats.set(event.chatId, next);
    void next.then(() => {
      if (r.chats.get(event.chatId) === next) r.chats.delete(event.chatId);
    });
  }

  /** On the allow list, and not claimed by an account that has since left the team (#319). */
  private allowed(bridge: Bridge, userId: string | undefined): boolean {
    if (userId === undefined || !onAllowList(bridge, userId)) return false;
    const person = bridge.people?.[userId];
    return person === undefined || this.isMember(person);
  }

  /** What an adapter gets besides its secrets (#351): its saved state and the public URL. */
  private host(id: string): AdapterHost {
    return {
      state: { get: () => this.store.stateOf(id), set: (value) => this.store.setState(id, value) },
      publicUrl: this.publicUrl,
      bridge: () => this.store.get(id),
      ignored: (mail) => {
        const list = [mail, ...(this.ignoredMail.get(id) ?? [])].slice(0, MAX_IGNORED);
        this.ignoredMail.set(id, list);
      },
    };
  }

  private async handle(bridge: Bridge, r: Running, event: BridgeInput): Promise<void> {
    // Anything from the chat opens its window: replies that waited go out before this is answered (#351).
    await this.release(bridge.id, r, event.chatId);
    const reply = this.replier(bridge.id, r, event.chatId, event.kind === "message" ? event.replyThread : undefined);
    if (event.kind !== "message") {
      if (this.sink.input) await this.sink.input(bridge, event, reply);
      return;
    }
    const routed = route(bridge, event.chatId, event.text, this.sink.visibleBots(bridge));
    if (routed.kind === "unlinked") {
      if (r.told.has(event.chatId)) return;
      r.told.add(event.chatId);
      await reply.send({ text: NOT_LINKED });
      return;
    }
    const authorId = senderOf(bridge, event.userId);
    for (const target of routed.targets) {
      await this.sink.message({ bridge, link: routed.link, target, event, reply, ...(authorId ? { authorId } : {}) });
    }
  }

  /** Notes an unlinked chat an allowed person wrote in, for Settings to offer (#344). */
  private remember(id: string, event: Extract<BridgeInput, { kind: "message" }>): void {
    let chats = this.recent.get(id);
    if (!chats) {
      chats = new Map();
      this.recent.set(id, chats);
    }
    const before = chats.get(event.chatId);
    const chatName = shortName(event.chatName) ?? before?.chatName;
    const userName = shortName(event.userName) ?? before?.userName;
    // Re-inserted so the map's order is oldest first.
    chats.delete(event.chatId);
    chats.set(event.chatId, {
      chatId: event.chatId,
      ...(chatName ? { chatName } : {}),
      ...(userName ? { userName } : {}),
      lastSeen: this.now(),
    });
    for (const old of chats.keys()) {
      if (chats.size <= MAX_RECENT_CHATS) break;
      chats.delete(old);
    }
    this.lookup(id, event.chatId);
  }

  private replier(id: string, r: Running, chatId: string, replyThread: string | undefined): Replier {
    const thread = replyThread ? { replyThread } : {};
    const limits = r.adapter?.limits ?? { textLength: 2000, editIntervalMs: 1500, canEdit: false, fileBytes: 0 };
    const canDownload = r.adapter?.download !== undefined;
    return {
      send: (m) => this.send(id, chatId, { ...thread, ...m }),
      edit: (ref, m) => this.edit(id, ref, m),
      // Downloads go through the paced queue too: they are calls to the app's API.
      ...(canDownload
        ? {
            download: (file: BridgeFile) =>
              this.outbound(id, (a, signal) => {
                if (!a.download) throw new BridgeError("This app can't send files to the bot.");
                return a.download(file, signal);
              }),
          }
        : {}),
      limits,
      signal: r.controller.signal,
    };
  }

  /** Runs one call to the app after those before it, waiting out the app's rate limit and retrying on a 429. */
  private outbound<T>(id: string, call: (a: BridgeAdapter, signal: AbortSignal) => Promise<T>): Promise<T> {
    const r = this.running.get(id);
    if (!r) return Promise.reject(new BridgeError("The bridge isn't running."));
    const signal = r.controller.signal;
    const run = async (): Promise<T> => {
      for (let tries = 1; ; tries++) {
        const wait = r.notBefore - this.now();
        if (wait > 0) await sleep(wait, signal);
        const adapter = r.adapter;
        if (!adapter) throw new BridgeError("The bridge isn't connected yet.");
        try {
          return await call(adapter, signal);
        } catch (err) {
          if (!(err instanceof RetryAfterError) || tries >= SEND_TRIES || signal.aborted) throw err;
          r.notBefore = this.now() + err.retryAfterMs;
        }
      }
    };
    const result = r.outbound.then(run, run);
    // The queue goes on after a failure; the caller sees it.
    r.outbound = result.catch(() => undefined);
    return result;
  }

  private factory(kind: string): AdapterFactory {
    const f = this.factories.get(kind);
    if (!f) throw new BridgeError(`${label(kind)} bridges aren't available yet.`);
    return f;
  }

  private need(id: string): Bridge {
    const b = this.store.get(id);
    if (!b) throw new BridgeStoreError("There's no such bridge.");
    return b;
  }
}

/** A name from the app, made safe to show: no control characters, not too long. Undefined when empty. */
function shortName(name: string | undefined): string | undefined {
  const n = name
    ?.replace(/\p{Cc}+/gu, " ")
    .trim()
    .slice(0, MAX_RECENT_NAME);
  return n ? n : undefined;
}

const LABELS: Readonly<Record<BridgeKind, string>> = {
  slack: "Slack",
  telegram: "Telegram",
  discord: "Discord",
  teams: "Microsoft Teams",
  whatsapp: "WhatsApp",
  matrix: "Matrix",
  signal: "Signal",
  email: "Email",
};

const label = (kind: string) => LABELS[kind as BridgeKind] ?? kind.charAt(0).toUpperCase() + kind.slice(1);

/** Where an app posts to a bridge (#351). */
export function webhookUrl(publicUrl: string, b: Pick<Bridge, "id" | "kind">): string {
  return `${publicUrl.replace(/\/+$/, "")}/bridges/${encodeURIComponent(b.id)}/${b.kind}/webhook`;
}

/**
 * The message without its buttons when the app takes fewer, or shorter labels (#351, FR-MSG2-1); unchanged
 * otherwise. Pure. Approval cards keep their `approve N` / `deny N` line, so nothing is lost.
 */
export function fitButtons(m: OutMessage, limits: BridgeLimits | undefined): OutMessage {
  const buttons = m.buttons;
  if (!buttons?.length || !limits) return m;
  const max = limits.buttons ?? Number.POSITIVE_INFINITY;
  const title = limits.buttonTitle ?? Number.POSITIVE_INFINITY;
  if (buttons.length <= max && buttons.every((b) => b.label.length <= title)) return m;
  const { buttons: _dropped, ...rest } = m;
  return rest;
}

/** The secrets a kind asks for, from `given`, else `saved`; a required one missing is refused. */
function pickSecrets(
  factory: AdapterFactory,
  given: Readonly<Record<string, string>>,
  saved: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const out: Record<string, string> = {};
  const optional = new Set(
    fieldsOf(factory)
      .filter((f) => f.secret && !f.required)
      .map((f) => f.name),
  );
  const names = [...new Set([...factory.secretNames, ...optional])];
  for (const name of names) {
    const v = given[name] ?? saved[name];
    if (typeof v !== "string" || !v.trim()) {
      if (optional.has(name) && !factory.secretNames.includes(name)) continue;
      throw new BridgeStoreError(`Fill in the ${name}.`);
    }
    out[name] = v.trim();
  }
  return out;
}

/** The plain settings a kind asks for (#351), defaults filled in; a required one missing is refused. */
function pickConfig(factory: AdapterFactory, given: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of fieldsOf(factory)) {
    if (f.secret) continue;
    const raw = given[f.name];
    const v = (typeof raw === "string" ? raw.trim() : "") || f.default || "";
    if (!v) {
      if (f.required) throw new BridgeStoreError(`Fill in the ${f.label}.`);
      continue;
    }
    out[f.name] = v;
  }
  return out;
}

/** The app's answer to the credentials, with any error made safe to show: no token in it. */
async function checked(
  factory: AdapterFactory,
  secrets: Readonly<Record<string, string>>,
  signal: AbortSignal,
  config: Readonly<Record<string, string>>,
  ownerId: string | null,
): Promise<{ account: string }> {
  try {
    return await factory.check(secrets, signal, config, ownerId);
  } catch (err) {
    if (signal.aborted) throw err;
    const message = redact(err instanceof Error ? err.message : String(err), secrets);
    if (err instanceof BridgeAuthError) throw new BridgeAuthError(message);
    if (err instanceof BridgeError) throw new BridgeError(message);
    console.warn(`Couldn't check a ${factory.kind} bridge: ${message}`);
    throw new BridgeError(`Couldn't reach ${label(factory.kind)}. Try again in a moment.`);
  }
}

/** `text` with every secret value replaced, so no token reaches a log or the status. */
export function redact(text: string, secrets: Readonly<Record<string, string>>): string {
  let out = text;
  for (const v of Object.values(secrets)) if (v.length >= 4) out = out.split(v).join("[redacted]");
  return out;
}
