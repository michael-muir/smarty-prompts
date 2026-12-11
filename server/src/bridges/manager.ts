// The bridge core (#318): starts each saved bridge's adapter, reconnects with backoff, drops repeats and people not
// on the allow list, routes messages through links, and paces what goes out. Only the sink talks to the gateway.
import type {
  Bridge,
  BridgeEvent,
  BridgeFile,
  BridgeInput,
  BridgeLimits,
  BridgeLink,
  BridgeStatus,
  MessageRef,
  NewBridge,
  OutMessage,
  PublicBridge,
  RecentChat,
} from "../types.ts";
import { type AdapterFactory, type BridgeAdapter, BridgeAuthError, BridgeError, RetryAfterError } from "./adapter.ts";
import { Backoff, type BackoffOptions, sleep } from "./backoff.ts";
import { Dedupe } from "./dedupe.ts";
import { type Named, route, type Target } from "./links.ts";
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
}

export const NOT_LINKED = "This chat isn't linked to a bot yet. Link it in Settings › Bridges.";
/** Tries of one outbound call the app rate-limited, before giving up. */
export const SEND_TRIES = 4;
/** Unlinked chats remembered per bridge (#344); the oldest goes first. */
export const MAX_RECENT_CHATS = 10;
const MAX_RECENT_NAME = 60;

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
}

export interface ManagerOptions {
  store: BridgeStore;
  factories: readonly AdapterFactory[];
  sink: BridgeSink;
  backoff?: BackoffOptions;
  now?: () => number;
  /** Whether an account is still on the team (#319); a claim by someone who left is dropped. Default: yes. */
  isMember?: (accountId: string) => boolean;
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

  constructor(opts: ManagerOptions) {
    this.store = opts.store;
    this.factories = new Map(opts.factories.map((f) => [f.kind, f]));
    this.sink = opts.sink;
    this.backoffOpts = opts.backoff ?? {};
    this.now = opts.now ?? Date.now;
    this.isMember = opts.isMember ?? (() => true);
  }

  /** Whether bridges of this kind can be added here yet. */
  supports(kind: string): boolean {
    return this.factories.has(kind);
  }

  /** Starts every saved bridge. */
  startAll(): void {
    for (const b of this.store.list()) this.start(b.id);
  }

  /** Stops every bridge; resolves once each connection has closed. */
  async stopAll(): Promise<void> {
    await Promise.all([...this.running.keys()].map((id) => this.stop(id)));
  }

  status(id: string): BridgeStatus {
    return this.running.get(id)?.status ?? { state: "stopped", dropped: this.dropped.get(id) ?? 0 };
  }

  view(b: Bridge): PublicBridge {
    return { ...b, status: this.status(b.id), recentChats: this.recentChats(b) };
  }

  /** The bridge's unlinked chats that allowed people wrote in, newest first; linked ones drop out. */
  recentChats(b: Bridge): RecentChat[] {
    const linked = new Set(b.links.map((l) => l.chatId));
    return [...(this.recent.get(b.id)?.values() ?? [])]
      .filter((c) => !linked.has(c.chatId))
      .sort((x, y) => y.lastSeen - x.lastSeen);
  }

  /** Checks the credentials with the app, then saves and starts the bridge (FR-MSG-1). */
  async add(input: NewBridge, ownerId: string | null, signal: AbortSignal): Promise<Bridge> {
    const factory = this.factory(input.kind);
    const secrets = pick(input.secrets, factory.secretNames);
    const { account } = await checked(factory, secrets, signal);
    const bridge = this.store.create({ ...input, secrets }, ownerId, account);
    this.start(bridge.id);
    return bridge;
  }

  /** Checks the saved credentials again, or new ones (then saved), and restarts the bridge. */
  async check(id: string, signal: AbortSignal, secrets?: Readonly<Record<string, string>>): Promise<Bridge> {
    const bridge = this.need(id);
    const factory = this.factory(bridge.kind);
    const values = secrets ? pick(secrets, factory.secretNames, this.store.secretsOf(id)) : this.store.secretsOf(id);
    const { account } = await checked(factory, values, signal);
    const saved = this.store.setSecrets(id, secrets ? values : {}, account);
    await this.stop(id);
    this.start(id);
    return saved;
  }

  async remove(id: string): Promise<void> {
    this.need(id);
    await this.stop(id);
    this.store.remove(id);
    this.dedupes.delete(id);
    this.dropped.delete(id);
    this.recent.delete(id);
  }

  /** The app's limits for a running bridge. */
  limits(id: string): BridgeLimits | undefined {
    return this.running.get(id)?.adapter?.limits;
  }

  /** Posts a message through the bridge's paced queue (FR-MSG-9: retry-after honoured). */
  send(id: string, chatId: string, message: OutMessage): Promise<MessageRef> {
    return this.outbound(id, (a, signal) => a.send(chatId, message, signal));
  }

  edit(id: string, ref: MessageRef, message: OutMessage): Promise<void> {
    return this.outbound(id, (a, signal) => a.edit(ref, message, signal));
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
        const adapter = factory.create(bridge, secrets);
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
    // Stamped as it arrives, not when its chat's queue gets to it.
    if (event.kind === "message" && !bridge.links.some((l) => l.chatId === event.chatId)) this.remember(id, event);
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
    if (userId === undefined || !bridge.allow.includes(userId)) return false;
    const person = bridge.people?.[userId];
    return person === undefined || this.isMember(person);
  }

  private async handle(bridge: Bridge, r: Running, event: BridgeInput): Promise<void> {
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

const label = (kind: string) => (kind === "teams" ? "Microsoft Teams" : kind.charAt(0).toUpperCase() + kind.slice(1));

/** The secrets a kind asks for, from `given`, else `saved`; one missing is refused. */
function pick(
  given: Readonly<Record<string, string>>,
  names: readonly string[],
  saved: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of names) {
    const v = given[name] ?? saved[name];
    if (typeof v !== "string" || !v.trim()) throw new BridgeStoreError(`Fill in the ${name}.`);
    out[name] = v.trim();
  }
  return out;
}

/** The app's answer to the credentials, with any error made safe to show: no token in it. */
async function checked(
  factory: AdapterFactory,
  secrets: Readonly<Record<string, string>>,
  signal: AbortSignal,
): Promise<{ account: string }> {
  try {
    return await factory.check(secrets, signal);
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
