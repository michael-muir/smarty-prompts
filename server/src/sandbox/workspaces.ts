// The workspace store (#168, FR-SB-4): DATA_DIR/workspaces/<bot> holds each bot's files whatever sandbox runs it.
// The move from the old bots/<bot>/computer, keeping files in sync with a sandbox that has its own copy, and
// switching a bot from one provider to another.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, statSync } from "node:fs";
import { cp, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { checkBotId } from "../computer.ts";
import type { SandboxHandle, SandboxProvider } from "./types.ts";

export interface MigrationReport {
  moved: string[];
  failed: { botId: string; why: string }[];
}

/** What an old folder is renamed to once its copy is checked: kept until the move is confirmed. */
const MOVED_PREFIX = "computer.moved-";

export class WorkspaceStore {
  private readonly dataDir: string;
  private readonly now: () => Date;
  /** Copies a folder (tests make it go wrong). */
  private readonly copy: (from: string, to: string) => Promise<void>;

  constructor(dataDir: string, opts: { now?: () => Date; copy?: (from: string, to: string) => Promise<void> } = {}) {
    this.dataDir = dataDir;
    this.now = opts.now ?? (() => new Date());
    this.copy = opts.copy ?? ((from, to) => cp(from, to, { recursive: true, verbatimSymlinks: true }));
  }

  dirOf(botId: string): string {
    checkBotId(botId);
    return resolve(join(this.dataDir, "workspaces", botId));
  }

  private oldDirOf(botId: string): string {
    return resolve(join(this.dataDir, "bots", botId, "computer"));
  }

  /**
   * Moves each bot's files from bots/<bot>/computer to workspaces/<bot>: copied, checked file by file, and only then
   * the old folder renamed (not deleted). A bot already moved, or with nothing to move, is left alone.
   */
  async migrate(botIds: readonly string[], signal: AbortSignal): Promise<MigrationReport> {
    const report: MigrationReport = { moved: [], failed: [] };
    for (const botId of botIds) {
      signal.throwIfAborted();
      const to = this.dirOf(botId);
      const from = this.oldDirOf(botId);
      const moving = `${to}.moving`;
      // A copy cut short by a crash is started again.
      await rm(moving, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      if (existsSync(to) || !existsSync(from)) continue;
      try {
        await this.copy(from, moving);
        signal.throwIfAborted();
        const diff = await firstDifference(from, moving);
        if (diff) throw new Error(`the copy differs at ${diff}`);
        await rename(moving, to);
        const stamp = this.now().toISOString().slice(0, 10);
        await rename(from, join(from, "..", `${MOVED_PREFIX}${stamp}`));
        report.moved.push(botId);
      } catch (err) {
        await rm(moving, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
        if (signal.aborted) throw err;
        const why = err instanceof Error ? err.message : String(err);
        console.warn(`Couldn't move ${botId}'s files to ${to}; they stay in ${from} for now: ${why}`);
        report.failed.push({ botId, why });
      }
    }
    return report;
  }

  /** Where the bot's files are: the store, or the old folder while its move hasn't worked. */
  folderFor(botId: string): string {
    const to = this.dirOf(botId);
    const from = this.oldDirOf(botId);
    return !existsSync(to) && existsSync(from) ? from : to;
  }

  /** Moved bots whose old folder is still kept, waiting for the move to be confirmed. */
  pendingMoves(): { botId: string; oldDir: string }[] {
    const bots = join(this.dataDir, "bots");
    if (!existsSync(bots)) return [];
    const out: { botId: string; oldDir: string }[] = [];
    for (const botId of readdirSync(bots)) {
      const dir = join(bots, botId);
      if (!/^[a-z0-9-]+$/.test(botId) || !statSync(dir).isDirectory()) continue;
      for (const name of readdirSync(dir)) {
        if (name.startsWith(MOVED_PREFIX)) out.push({ botId, oldDir: resolve(join(dir, name)) });
      }
    }
    return out;
  }

  /** The move worked (a run succeeded, or the user said so): the kept old folder goes. */
  async confirmMove(botId: string): Promise<void> {
    for (const p of this.pendingMoves()) {
      if (p.botId === botId) await rm(p.oldDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
  }

  /** Replaces the bot's files with a sandbox's export, swapped in whole so a half-finished export never lands. */
  exportFrom(provider: SandboxProvider, h: SandboxHandle, signal: AbortSignal): Promise<void> {
    // One export per bot at a time: the timer's and stop's would share the incoming folder.
    const prev = this.exporting.get(h.botId) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(() => this.exportNow(provider, h, signal));
    const tracked = next.catch(() => {});
    this.exporting.set(h.botId, tracked);
    void tracked.then(() => {
      if (this.exporting.get(h.botId) === tracked) this.exporting.delete(h.botId);
    });
    return next;
  }

  private readonly exporting = new Map<string, Promise<void>>();

  private async exportNow(provider: SandboxProvider, h: SandboxHandle, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const to = this.dirOf(h.botId);
    if (resolve(h.workspaceDir) === to) return; // the sandbox works in the store itself (a bind mount)
    const incoming = `${to}.incoming`;
    const old = `${to}.old`;
    await rm(incoming, { recursive: true, force: true });
    try {
      await provider.files.exportWorkspace(h, incoming, signal);
      await rm(old, { recursive: true, force: true });
      if (existsSync(to)) await rename(to, old);
      await rename(incoming, to);
      await rm(old, { recursive: true, force: true });
    } finally {
      await rm(incoming, { recursive: true, force: true });
    }
  }

  /** Gives a sandbox the bot's files. */
  async importInto(provider: SandboxProvider, h: SandboxHandle, signal: AbortSignal): Promise<void> {
    const from = this.dirOf(h.botId);
    if (resolve(h.workspaceDir) === from || !existsSync(from)) return;
    await provider.files.importWorkspace(h, from, signal);
  }
}

/** The first relative path whose kind, size or contents differ between two folders; undefined when they match. */
async function firstDifference(a: string, b: string): Promise<string | undefined> {
  const walk = async (root: string, dir: string, out: Map<string, string>) => {
    for (const d of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, d.name);
      const rel = relative(root, full);
      if (d.isDirectory()) {
        out.set(rel, "dir");
        await walk(root, full, out);
      } else if (d.isFile()) {
        const size = (await stat(full)).size;
        out.set(
          rel,
          `${size}:${createHash("sha256")
            .update(await readFile(full))
            .digest("hex")}`,
        );
      } else out.set(rel, "other");
    }
  };
  const left = new Map<string, string>();
  const right = new Map<string, string>();
  await walk(a, a, left);
  await walk(b, b, right);
  for (const [rel, sum] of left) if (right.get(rel) !== sum) return rel;
  for (const rel of right.keys()) if (!left.has(rel)) return rel;
  return undefined;
}

/** Keeps a sandbox that has its own copy in sync: imports on ensure, exports on stop and every `everyMs`. */
export class WorkspaceSync {
  private readonly store: WorkspaceStore;
  private readonly provider: SandboxProvider;
  private readonly everyMs: number;
  private readonly timers = new Map<string, ReturnType<typeof setInterval>>();

  constructor(store: WorkspaceStore, provider: SandboxProvider, opts: { everyMs?: number } = {}) {
    this.store = store;
    this.provider = provider;
    this.everyMs = opts.everyMs ?? 5 * 60_000;
  }

  async ensure(botId: string, signal: AbortSignal): Promise<SandboxHandle> {
    const h = await this.provider.ensure(botId, signal);
    await this.store.importInto(this.provider, h, signal);
    if (!this.timers.has(botId) && resolve(h.workspaceDir) !== this.store.dirOf(botId)) {
      const timer = setInterval(() => {
        this.store
          .exportFrom(this.provider, h, AbortSignal.timeout(this.everyMs))
          .catch((err: unknown) => console.warn(`Couldn't save ${botId}'s files from its computer:`, err));
      }, this.everyMs);
      timer.unref();
      this.timers.set(botId, timer);
    }
    return h;
  }

  async stop(h: SandboxHandle, signal: AbortSignal): Promise<void> {
    clearInterval(this.timers.get(h.botId));
    this.timers.delete(h.botId);
    await this.store.exportFrom(this.provider, h, signal);
    await this.provider.stop(h, signal);
  }

  close(): void {
    for (const t of this.timers.values()) clearInterval(t);
    this.timers.clear();
  }
}

/**
 * Moves a bot to another provider, keeping its files: stop and export on the old one, ensure and import on the new.
 * A failure leaves the bot on the old provider and the store as the export left it.
 */
export async function switchProvider(
  botId: string,
  from: SandboxProvider,
  to: SandboxProvider,
  store: WorkspaceStore,
  signal: AbortSignal,
): Promise<SandboxHandle> {
  const old = await from.ensure(botId, signal);
  await store.exportFrom(from, old, signal);
  await from.stop(old, signal);
  const h = await to.ensure(botId, signal);
  await store.importInto(to, h, signal);
  return h;
}
