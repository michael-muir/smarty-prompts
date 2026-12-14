// Bridges saved to <dataDir>/bridges.json (FR-MSG-1); their tokens in the secret store, never in the file. Each
// adapter's own small state (#351) is in <dataDir>/bridge-state/<id>.json.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SecretStore } from "../secrets.ts";
import { BRIDGE_KINDS, type Bridge, type BridgeKind, type BridgeLink, type Visibility } from "../types.ts";
import { ANY_CHAT } from "./links.ts";

/** Email thread links with no message for this long are pruned (#392). */
export const THREAD_LINK_IDLE_MS = 30 * 24 * 60 * 60 * 1000;
const TOUCH_EVERY_MS = 60 * 60 * 1000;

export const MAX_BRIDGE_NAME = 60;
export const MAX_ALLOW = 500;
const MAX_ID = 200;
const MAX_SECRET = 10_000;
const SECRET_NAME = /^[A-Za-z][A-Za-z0-9]{0,39}$/;
const MAX_CONFIG = 20;
const MAX_CONFIG_VALUE = 2000;
/** An adapter's saved state is a cursor or a few timestamps; a larger one is a bug, refused rather than written. */
export const MAX_STATE_BYTES = 256 * 1024;

/** A change the store refuses, with a message for the user. */
export class BridgeStoreError extends Error {}

const secretAccount = (id: string, name: string) => `bridge:${id}/${name}`;

export class BridgeStore {
  private readonly file: string;
  private readonly stateDir: string;
  private readonly secrets: SecretStore;
  private readonly bridges = new Map<string, Bridge>();

  constructor(dataDir: string, secrets: SecretStore) {
    mkdirSync(dataDir, { recursive: true });
    this.file = join(dataDir, "bridges.json");
    this.stateDir = join(dataDir, "bridge-state");
    this.secrets = secrets;
    if (existsSync(this.file)) {
      const saved = JSON.parse(readFileSync(this.file, "utf8")) as { bridges?: Bridge[] };
      for (const b of saved.bridges ?? []) this.bridges.set(b.id, b);
    }
  }

  list(): Bridge[] {
    return [...this.bridges.values()];
  }

  get(id: string): Bridge | undefined {
    return this.bridges.get(id);
  }

  /** Saves a bridge whose credentials were already checked; `account` is who the app said it is. */
  create(
    input: {
      kind: BridgeKind;
      name: string;
      secrets: Readonly<Record<string, string>>;
      config?: Readonly<Record<string, string>>;
      allow?: readonly string[];
    },
    ownerId: string | null,
    account?: string,
  ): Bridge {
    if (!(BRIDGE_KINDS as readonly string[]).includes(input.kind)) throw new BridgeStoreError("Unknown kind of app.");
    const values = checkSecrets(input.secrets);
    const config = checkConfig(input.config ?? {});
    const bridge: Bridge = {
      id: randomUUID(),
      ownerId,
      visibility: "private",
      kind: input.kind,
      name: cleanName(input.name),
      secretRefs: Object.keys(values),
      allow: cleanIds(input.allow ?? []),
      links: [],
      ...(account ? { account } : {}),
      ...(Object.keys(config).length ? { config } : {}),
      createdAt: Date.now(),
    };
    for (const [k, v] of Object.entries(values)) this.secrets.set(secretAccount(bridge.id, k), v);
    this.bridges.set(bridge.id, bridge);
    this.save();
    return bridge;
  }

  /** The bridge's secret values, for its adapter only. Throws when one is missing (the keychain lost it). */
  secretsOf(id: string): Record<string, string> {
    const b = this.need(id);
    const out: Record<string, string> = {};
    for (const name of b.secretRefs) {
      const v = this.secrets.get(secretAccount(id, name));
      if (v === undefined) throw new BridgeStoreError(`The bridge's ${name} is missing. Add the bridge again.`);
      out[name] = v;
    }
    return out;
  }

  /**
   * New secret values (already checked with the app); names not given are kept. `config`, when given, replaces the
   * plain settings whole (#351).
   */
  setSecrets(
    id: string,
    values: Readonly<Record<string, string>>,
    account?: string,
    config?: Readonly<Record<string, string>>,
  ): Bridge {
    const b = this.need(id);
    const checked = checkSecrets(values);
    const settings = config === undefined ? undefined : checkConfig(config);
    for (const [k, v] of Object.entries(checked)) this.secrets.set(secretAccount(id, k), v);
    const refs = [...new Set([...b.secretRefs, ...Object.keys(checked)])];
    const { config: oldConfig, ...rest } = b;
    const nextConfig = settings ?? oldConfig;
    return this.put({
      ...rest,
      secretRefs: refs,
      ...(account ? { account } : {}),
      ...(nextConfig && Object.keys(nextConfig).length ? { config: nextConfig } : {}),
    });
  }

  /** The adapter's saved state (#351); undefined when none was saved or it can't be read (logged). */
  stateOf(id: string): unknown {
    this.need(id);
    const file = this.stateFile(id);
    if (!existsSync(file)) return undefined;
    try {
      return JSON.parse(readFileSync(file, "utf8")) as unknown;
    } catch (err) {
      console.warn(`Couldn't read bridge ${id}'s saved state:`, err instanceof Error ? err.message : err);
      return undefined;
    }
  }

  /** Saves the adapter's state whole (#351). Throws when it's too big or can't be written. */
  setState(id: string, value: unknown): void {
    this.need(id);
    const text = JSON.stringify(value ?? null);
    if (Buffer.byteLength(text) > MAX_STATE_BYTES) throw new BridgeStoreError("The bridge's saved state is too big.");
    mkdirSync(this.stateDir, { recursive: true });
    const file = this.stateFile(id);
    writeFileSync(`${file}.tmp`, text);
    renameSync(`${file}.tmp`, file);
  }

  // Bridge ids are made here (UUIDs), so they are safe as file names.
  private stateFile(id: string): string {
    return join(this.stateDir, `${id}.json`);
  }

  update(id: string, change: { name?: string; allow?: readonly string[]; visibility?: Visibility }): Bridge {
    const b = this.need(id);
    const allow = change.allow !== undefined ? cleanIds(change.allow) : b.allow;
    // Someone taken off the allow list loses their claim too.
    const people = Object.fromEntries(Object.entries(b.people ?? {}).filter(([u]) => allow.includes(u)));
    const { people: _old, ...rest } = b;
    return this.put({
      ...rest,
      ...(change.name !== undefined ? { name: cleanName(change.name) } : {}),
      allow,
      ...(Object.keys(people).length ? { people } : {}),
      ...(change.visibility !== undefined ? { visibility: change.visibility } : {}),
    });
  }

  /** Records that a platform user on the allow list is this team member (#319); replaces an earlier claim. */
  claim(id: string, userId: string, accountId: string): Bridge {
    const b = this.need(id);
    if (!b.allow.includes(userId)) throw new BridgeStoreError("Add that user id to the allow list first.");
    return this.put({ ...b, people: { ...b.people, [userId]: cleanId(accountId, "account id") } });
  }

  /** Forgets who a platform user is: their messages run as the bridge's owner again. */
  unclaim(id: string, userId: string): Bridge {
    const b = this.need(id);
    const { [userId]: _gone, ...people } = b.people ?? {};
    const { people: _old, ...rest } = b;
    return this.put({ ...rest, ...(Object.keys(people).length ? { people } : {}) });
  }

  /** Links a chat to a bot's conversation, replacing the chat's earlier link. */
  link(id: string, link: Omit<BridgeLink, "linkedAt">): Bridge {
    const b = this.need(id);
    const chatId = cleanId(link.chatId, "chat id");
    const next: BridgeLink = {
      chatId,
      botId: cleanId(link.botId, "bot id"),
      ...(link.threadId ? { threadId: cleanId(link.threadId, "thread id") } : {}),
      ...(link.chatName ? { chatName: link.chatName.trim().slice(0, MAX_BRIDGE_NAME) } : {}),
      linkedAt: Date.now(),
    };
    return this.put({ ...b, links: [...b.links.filter((l) => l.chatId !== chatId), next] });
  }

  /**
   * Notes that a message came through a chat's per-thread link (#392). Written at most hourly per link, so a busy
   * thread doesn't rewrite the file on every email. A chat without such a link is left alone.
   */
  touch(id: string, chatId: string, now = Date.now()): void {
    const b = this.bridges.get(id);
    const link = b?.links.find((l) => l.chatId === chatId && l.chatId !== ANY_CHAT && l.threadId);
    if (!b || !link || now - (link.lastActive ?? link.linkedAt) < TOUCH_EVERY_MS) return;
    this.put({ ...b, links: b.links.map((l) => (l === link ? { ...l, lastActive: now } : l)) });
  }

  /**
   * Removes email bridges' per-thread links with no message for `idleMs` (#392): each email thread adds one under the
   * bridge-wide link and nothing else removes them. The bridge-wide link, other apps' links and the threads in the
   * bot's chat stay; a later email in a pruned thread starts a new thread there. Returns how many were removed.
   */
  pruneIdleThreads(now = Date.now(), idleMs = THREAD_LINK_IDLE_MS): number {
    let removed = 0;
    for (const b of this.list()) {
      if (b.kind !== "email") continue;
      const keep = b.links.filter(
        (l) => l.chatId === ANY_CHAT || !l.threadId || now - (l.lastActive ?? l.linkedAt) < idleMs,
      );
      if (keep.length === b.links.length) continue;
      removed += b.links.length - keep.length;
      this.put({ ...b, links: keep });
    }
    return removed;
  }

  unlink(id: string, chatId: string): Bridge {
    const b = this.need(id);
    return this.put({ ...b, links: b.links.filter((l) => l.chatId !== chatId) });
  }

  /** Removes a bridge with its secrets. A secret the store won't drop is logged: nothing uses it any more. */
  remove(id: string): void {
    const b = this.need(id);
    this.bridges.delete(id);
    this.save();
    try {
      rmSync(this.stateFile(id), { force: true });
    } catch (err) {
      console.warn(`Couldn't remove bridge ${id}'s saved state:`, err instanceof Error ? err.message : err);
    }
    for (const name of b.secretRefs) {
      try {
        this.secrets.delete(secretAccount(id, name));
      } catch (err) {
        console.warn(`Couldn't remove the ${name} of bridge ${id}:`, err instanceof Error ? err.message : err);
      }
    }
  }

  private need(id: string): Bridge {
    const b = this.bridges.get(id);
    if (!b) throw new BridgeStoreError("There's no such bridge.");
    return b;
  }

  private put(b: Bridge): Bridge {
    this.bridges.set(b.id, b);
    this.save();
    return b;
  }

  private save(): void {
    const temp = `${this.file}.tmp`;
    writeFileSync(temp, JSON.stringify({ bridges: this.list() }, null, 2));
    renameSync(temp, this.file);
  }
}

function cleanName(name: string): string {
  const n = name.trim();
  if (!n) throw new BridgeStoreError("Give the bridge a name.");
  if (n.length > MAX_BRIDGE_NAME) throw new BridgeStoreError(`Keep the name under ${MAX_BRIDGE_NAME} characters.`);
  return n;
}

function cleanId(id: string, what: string): string {
  const v = id.trim();
  if (!v || v.length > MAX_ID || /[\s\p{Cc}]/u.test(v)) throw new BridgeStoreError(`That ${what} isn't valid.`);
  return v;
}

function cleanIds(ids: readonly string[]): string[] {
  if (ids.length > MAX_ALLOW) throw new BridgeStoreError(`Allow at most ${MAX_ALLOW} people.`);
  return [...new Set(ids.map((i) => cleanId(i, "user id")))];
}

/** Plain settings (#351): short names, one-line values; empty ones are left out. */
function checkConfig(values: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(values)) {
    if (!SECRET_NAME.test(k)) throw new BridgeStoreError("That setting's name isn't valid.");
    if (typeof v !== "string" || v.length > MAX_CONFIG_VALUE || /\p{Cc}/u.test(v))
      throw new BridgeStoreError(`The ${k} isn't valid.`);
    if (v.trim()) out[k] = v.trim();
  }
  if (Object.keys(out).length > MAX_CONFIG) throw new BridgeStoreError("Too many settings.");
  return out;
}

function checkSecrets(values: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(values)) {
    if (!SECRET_NAME.test(k)) throw new BridgeStoreError("That token name isn't valid.");
    if (typeof v !== "string" || !v.trim() || v.length > MAX_SECRET) throw new BridgeStoreError(`Fill in the ${k}.`);
    out[k] = v.trim();
  }
  return out;
}
