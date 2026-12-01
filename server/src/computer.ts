// "Bot's computer": where a bot's agent works.
//
// The reference app gives every bot a Linux box (/home/box) with a desktop, VNC and a
// shared skills folder. This first step uses a local folder per bot. A
// container-backed implementation (Docker or WSL, with noVNC for the live view)
// can replace it without touching the gateway or providers.
import { existsSync, mkdirSync } from "node:fs";
import { readdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { SandboxRef } from "./types.ts";

export interface BotComputer {
  /** Directory the agent treats as its home/workspace. In a container, it's mounted as the container's home. */
  readonly workspaceDir: string;
  /** The bot's container, where its commands run (#100). Absent for a plain folder: commands run on the host. */
  readonly sandbox?: SandboxRef;
}

/** A container computer's state, for the bot panel (#106). */
export type ContainerState = "absent" | "asleep" | "awake";

export interface ComputerManager {
  /** Containers only: the bot's computer is in use now (a run, the live view), so it isn't put to sleep. */
  used?(botId: string): void;
  /** Containers only: whether the bot's container exists and runs. */
  status?(botId: string): Promise<ContainerState>;
  /** Containers only: wakes the bot's computer and returns where its desktop is, and its VNC password. */
  desktop?(botId: string, signal?: AbortSignal): Promise<{ port: number; password: string }>;
  /** Containers only: the same for a running computer, read without changing anything; undefined if not running. */
  desktopInfo?(botId: string): Promise<{ port: number; password: string } | undefined>;
  /** The bot's computer, made or started if need be; `signal` ends the wait (Stop). */
  ensure(botId: string, signal?: AbortSignal): Promise<BotComputer>;
  /** Deletes the bot's computer and everything on it. */
  remove(botId: string): Promise<void>;
}

export const checkBotId = (botId: string) => {
  if (!/^[a-z0-9-]+$/.test(botId)) throw new Error(`Invalid bot id ${botId}`);
};

export class LocalFolderComputers implements ComputerManager {
  private readonly dataDir: string;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
  }

  /**
   * Where a bot's workspace folder is (whether or not it exists yet): DATA_DIR/workspaces/<bot> (#168), or the old
   * bots/<bot>/computer while that bot's move hasn't worked.
   */
  folderOf(botId: string): string {
    checkBotId(botId);
    const moved = resolve(join(this.dataDir, "workspaces", botId));
    const old = resolve(join(this.dataDir, "bots", botId, "computer"));
    return !existsSync(moved) && existsSync(old) ? old : moved;
  }

  /** The bot's own folder, for what isn't its workspace (its sign-in copies). */
  botDirOf(botId: string): string {
    checkBotId(botId);
    return resolve(join(this.dataDir, "bots", botId));
  }

  async ensure(botId: string): Promise<BotComputer> {
    const workspaceDir = this.folderOf(botId);
    // Shared across bots, like the reference app's /home/box/agent-data/workflows skills library.
    mkdirSync(join(workspaceDir, "agent-data", "workflows"), { recursive: true });
    return { workspaceDir };
  }

  async remove(botId: string): Promise<void> {
    checkBotId(botId); // the id becomes a path: never let it climb out of bots/
    const botDir = resolve(join(this.dataDir, "bots", botId));
    // A few retries: on Windows a file just closed by a tool can stay locked for a moment. The old location and a
    // kept pre-move copy (#168) go too.
    const gone = { recursive: true, force: true, maxRetries: 3, retryDelay: 100 } as const;
    await rm(resolve(join(this.dataDir, "workspaces", botId)), gone);
    await rm(join(botDir, "computer"), gone);
    if (existsSync(botDir)) {
      for (const name of await readdir(botDir)) {
        if (name.startsWith("computer.moved-")) await rm(join(botDir, name), gone);
      }
    }
  }
}
