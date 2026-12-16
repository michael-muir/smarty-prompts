// The memory store (#256): what each bot remembers, and what every bot shares, as JSONL files in DATA_DIR/memory.
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { redact } from "../secrets.ts";
import { type DataOwner, owns, savedBy } from "../teams/owner.ts";
import { type Memory, type MemoryAccess, type MemoryChange, SHARED_MEMORY } from "../types.ts";

export class MemoryError extends Error {}

export const MAX_MEMORY_LENGTH = 1_000;
/** About 500 tokens of memories at the start of a run. */
export const CONTEXT_BUDGET = 2_000;

/** Shapes of keys and tokens that must never be remembered, whatever the bot's saved secrets are. */
const KEY_SHAPES = [
  /\bsk-[A-Za-z0-9_-]{16,}/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAIza[0-9A-Za-z_-]{30,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

/** Whether `text` holds one of `secrets`' values (as `redact` finds them) or something shaped like a key. */
export const holdsSecret = (text: string, secrets: Readonly<Record<string, string>> = {}): boolean =>
  redact(text, secrets) !== text || KEY_SHAPES.some((re) => re.test(text));

/** Why `text` can't be remembered, or undefined when it can. `secrets` are the bot's own secret values. */
export function memoryProblem(text: string, secrets: Readonly<Record<string, string>> = {}): string | undefined {
  if (!text.trim()) return "A memory needs some text.";
  if (text.length > MAX_MEMORY_LENGTH) return `A memory can be at most ${MAX_MEMORY_LENGTH} characters.`;
  if (holdsSecret(text, secrets)) {
    return "That looks like a password or key. Secrets aren't kept in memory; ask for them with request_secret.";
  }
  return undefined;
}

const words = (text: string): Set<string> => new Set(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);

/** Memories ranked for a query: the most query words first, the newest among equals. Non-matches are left out. */
export function rank(memories: readonly Memory[], query: string): Memory[] {
  const q = words(query);
  return memories
    .map((m) => {
      const w = words(m.text);
      let score = 0;
      for (const word of q) if (w.has(word)) score++;
      return { m, score };
    })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || b.m.updatedAt - a.m.updatedAt)
    .map((s) => s.m);
}

/** The block added to a run's instructions: relevant memories first, then the newest, within `budget` characters. */
export function contextBlock(memories: readonly Memory[], prompt: string, budget = CONTEXT_BUDGET): string {
  const ranked = rank(memories, prompt);
  const seen = new Set(ranked.map((m) => m.id));
  const order = [...ranked, ...[...memories].sort((a, b) => b.updatedAt - a.updatedAt).filter((m) => !seen.has(m.id))];
  const lines: string[] = [];
  let used = 0;
  for (const m of order) {
    const line = `- ${m.text.replace(/\s+/g, " ").trim()} (${m.id})`;
    if (used + line.length + 1 > budget) continue;
    lines.push(line);
    used += line.length + 1;
  }
  if (!lines.length) return "";
  return [
    "What you remember from earlier chats (use recall to find more, forget to drop one that's wrong):",
    ...lines,
  ].join("\n");
}

const fileName = (botId: string): string =>
  /^[A-Za-z0-9_-]{1,100}$/.test(botId)
    ? `${botId}.jsonl`
    : `${createHash("sha256").update(botId).digest("hex").slice(0, 32)}.jsonl`;

export class MemoryStore {
  private readonly dir: string;
  private readonly settingsFile: string;
  private readonly cache = new Map<string, Memory[]>();
  private off: Set<string>;

  constructor(dataDir: string) {
    this.dir = join(dataDir, "memory");
    this.settingsFile = join(this.dir, "settings.json");
    mkdirSync(this.dir, { recursive: true });
    this.off = new Set(this.readSettings());
  }

  /** Every memory, each bot's and the shared ones; only `owner`'s on a team (#285). */
  all(owner?: DataOwner): Memory[] {
    const out: Memory[] = [];
    for (const name of readdirSync(this.dir)) {
      if (!name.endsWith(".jsonl")) continue;
      out.push(...this.readFile(name));
    }
    return out.filter((m) => owns(owner, m.personId)).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /**
   * The memories a bot sees for `owner`: their own with this bot, the bot's team facts (#400), whoever saved them,
   * and their shared ones.
   */
  visibleTo(botId: string, owner?: DataOwner): Memory[] {
    const bot = this.load(botId).filter((m) => m.scope === "team" || owns(owner, m.personId));
    return [...bot, ...this.load(SHARED_MEMORY).filter((m) => owns(owner, m.personId))];
  }

  /** A bot's team facts (#400), newest first. */
  teamFacts(botId: string): Memory[] {
    return this.load(botId)
      .filter((m) => m.scope === "team")
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /** Makes a bot's team facts personal again (#400): each goes back to the person who saved it. */
  demote(botId: string, ids: readonly string[]): Memory[] {
    const list = this.load(botId);
    const wanted = new Set(ids);
    if (list.filter((m) => wanted.has(m.id) && m.scope === "team").length !== wanted.size) {
      throw new MemoryError("Some of those aren't this bot's team facts.");
    }
    const now = Date.now();
    const next = list.map((m) => {
      if (!wanted.has(m.id)) return m;
      const { scope: _scope, ...rest } = m;
      return { ...rest, updatedAt: now };
    });
    this.write(botId, next);
    return next.filter((m) => wanted.has(m.id));
  }

  /** Makes a bot's facts team facts (#400). The caller has checked whose they are; ids not on this bot are refused. */
  promote(botId: string, ids: readonly string[]): Memory[] {
    const list = this.load(botId);
    const wanted = new Set(ids);
    const found = list.filter((m) => wanted.has(m.id));
    if (found.length !== wanted.size) throw new MemoryError("Some of those memories aren't this bot's.");
    const now = Date.now();
    const next = list.map((m) => (wanted.has(m.id) ? { ...m, scope: "team" as const, updatedAt: now } : m));
    this.write(botId, next);
    return next.filter((m) => wanted.has(m.id));
  }

  get(id: string): Memory | undefined {
    return this.all().find((m) => m.id === id);
  }

  add(
    botId: string,
    text: string,
    source?: string,
    secrets?: Readonly<Record<string, string>>,
    owner?: DataOwner,
  ): Memory {
    const problem = memoryProblem(text, secrets);
    if (problem) throw new MemoryError(problem);
    const now = Date.now();
    const memory: Memory = {
      id: randomUUID().slice(0, 8),
      botId,
      ...savedBy(owner),
      text: text.trim(),
      ...(source ? { source } : {}),
      createdAt: now,
      updatedAt: now,
    };
    this.write(botId, [...this.load(botId), memory]);
    return memory;
  }

  update(id: string, change: MemoryChange, secrets?: Readonly<Record<string, string>>): Memory {
    const current = this.get(id);
    if (!current) throw new MemoryError("That memory doesn't exist.");
    if (change.text !== undefined) {
      const problem = memoryProblem(change.text, secrets);
      if (problem) throw new MemoryError(problem);
    }
    const next: Memory = {
      ...current,
      ...(change.text !== undefined ? { text: change.text.trim(), source: "settings" } : {}),
      ...(change.shared ? { botId: SHARED_MEMORY } : {}),
      updatedAt: Date.now(),
    };
    if (next.botId === current.botId) {
      this.write(
        current.botId,
        this.load(current.botId).map((m) => (m.id === id ? next : m)),
      );
    } else {
      this.write(next.botId, [...this.load(next.botId), next]);
      this.write(
        current.botId,
        this.load(current.botId).filter((m) => m.id !== id),
      );
    }
    return next;
  }

  remove(id: string): boolean {
    const current = this.get(id);
    if (!current) return false;
    this.write(
      current.botId,
      this.load(current.botId).filter((m) => m.id !== id),
    );
    return true;
  }

  /** A deleted bot's memories go with it; shared ones stay. */
  removeBot(botId: string): void {
    if (botId === SHARED_MEMORY) return;
    rmSync(join(this.dir, fileName(botId)), { force: true });
    this.cache.delete(botId);
    if (this.off.delete(botId)) this.saveSettings();
  }

  /** The bots whose memory is off. */
  offBots(): string[] {
    return [...this.off].sort();
  }

  enabled(botId: string): boolean {
    return !this.off.has(botId);
  }

  setEnabled(botId: string, enabled: boolean): void {
    if (enabled === !this.off.has(botId)) return;
    if (enabled) this.off.delete(botId);
    else this.off.add(botId);
    this.saveSettings();
  }

  /**
   * A run's access to its bot's memory, or undefined when the bot's memory is off. On a team it is the memory of
   * `owner`, the person who started the run (#285): nobody else's is read, written or forgotten.
   */
  access(
    botId: string,
    source: string,
    secrets: () => Readonly<Record<string, string>>,
    owner?: DataOwner,
  ): MemoryAccess | undefined {
    if (!this.enabled(botId)) return undefined;
    return {
      remember: (text, shared) => this.add(shared ? SHARED_MEMORY : botId, text, source, secrets(), owner),
      recall: (query, limit) => rank(this.visibleTo(botId, owner), query).slice(0, limit),
      forget: (id) => {
        const m = this.get(id);
        return (
          m !== undefined &&
          (m.botId === botId || m.botId === SHARED_MEMORY) &&
          owns(owner, m.personId) &&
          this.remove(id)
        );
      },
      context: (prompt) => contextBlock(this.visibleTo(botId, owner), prompt),
    };
  }

  private load(botId: string): Memory[] {
    const cached = this.cache.get(botId);
    if (cached) return cached;
    const list = this.readFile(fileName(botId));
    this.cache.set(botId, list);
    return list;
  }

  private readFile(name: string): Memory[] {
    const file = join(this.dir, name);
    if (!existsSync(file)) return [];
    const out: Memory[] = [];
    let bad = 0;
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const m: unknown = JSON.parse(line);
        if (isMemory(m)) out.push(m);
        else bad++;
      } catch {
        bad++;
      }
    }
    // The count only: a memory's text never goes into the logs.
    if (bad) console.warn(`Skipped ${bad} unreadable line(s) in memory file ${name}`);
    return out;
  }

  private write(botId: string, list: Memory[]): void {
    const file = join(this.dir, fileName(botId));
    const temp = `${file}.tmp`;
    writeFileSync(temp, list.map((m) => `${JSON.stringify(m)}\n`).join(""));
    renameSync(temp, file);
    this.cache.set(botId, list);
  }

  private readSettings(): string[] {
    if (!existsSync(this.settingsFile)) return [];
    try {
      const v: unknown = JSON.parse(readFileSync(this.settingsFile, "utf8"));
      const off = v && typeof v === "object" && "off" in v ? v.off : undefined;
      return Array.isArray(off) ? off.filter((x): x is string => typeof x === "string") : [];
    } catch (err) {
      console.warn("Couldn't read the memory settings; memory is on for every bot", err);
      return [];
    }
  }

  private saveSettings(): void {
    const temp = `${this.settingsFile}.tmp`;
    writeFileSync(temp, JSON.stringify({ off: this.offBots() }, null, 2));
    renameSync(temp, this.settingsFile);
  }
}

function isMemory(v: unknown): v is Memory {
  if (!v || typeof v !== "object") return false;
  const m = v as Record<string, unknown>;
  return (
    typeof m.id === "string" &&
    typeof m.botId === "string" &&
    typeof m.text === "string" &&
    typeof m.createdAt === "number" &&
    typeof m.updatedAt === "number"
  );
}
