// Sleep and wake for bot computers (#29): a computer idle longer than the user's setting is stopped (its files and
// state kept), and started again by the next run or by opening its live view. Never while a run is using it.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type ComputerSettings, SLEEP_CHOICES } from "../types.ts";
import type { ContainerCli } from "./runtime.ts";

export const DEFAULT_COMPUTER_SETTINGS: ComputerSettings = { sleepAfterMinutes: 30 };

/** Whether a value is a setting the user can pick: one of the choices, or null for never. */
export function validSleep(v: unknown): v is ComputerSettings["sleepAfterMinutes"] {
  return v === null || (typeof v === "number" && (SLEEP_CHOICES as readonly number[]).includes(v));
}

/** The computer settings, kept in <data>/computer-settings.json. */
export class ComputerSettingsStore {
  private readonly file: string;
  private current: ComputerSettings;

  constructor(dataDir: string) {
    this.file = join(dataDir, "computer-settings.json");
    this.current = DEFAULT_COMPUTER_SETTINGS;
    if (existsSync(this.file)) {
      try {
        const parsed = JSON.parse(readFileSync(this.file, "utf8")) as { sleepAfterMinutes?: unknown };
        if (validSleep(parsed.sleepAfterMinutes)) this.current = { sleepAfterMinutes: parsed.sleepAfterMinutes };
      } catch (err) {
        console.warn(`Couldn't read ${this.file}; using the default settings`, err);
      }
    }
  }

  get(): ComputerSettings {
    return this.current;
  }

  /** Saves a setting the user picked; throws for anything else. */
  set(next: { sleepAfterMinutes: unknown }): ComputerSettings {
    if (!validSleep(next.sleepAfterMinutes)) throw new Error("sleepAfterMinutes must be 15, 30, 60, 240 or null");
    this.current = { sleepAfterMinutes: next.sleepAfterMinutes };
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.current));
    renameSync(tmp, this.file);
    return this.current;
  }
}

/** Puts idle bot containers to sleep: a check every `everyMs`. */
export class SleepWatch {
  private readonly cli: ContainerCli;
  private readonly isBusy: (botId: string) => boolean;
  private readonly settings: ComputerSettingsStore;
  private readonly now: () => number;
  private readonly everyMs: number;
  private readonly lastUse = new Map<string, number>();
  /** When the watch began: a container running from before counts as used then. */
  private readonly began: number;
  private timer: ReturnType<typeof setInterval> | undefined;
  private checking = false;
  /** Stops in flight: a run that starts meanwhile waits for its stop, then starts the computer again. */
  private readonly stopping = new Map<string, Promise<unknown>>();

  constructor(opts: {
    cli: ContainerCli;
    isBusy(botId: string): boolean;
    settings: ComputerSettingsStore;
    now?: () => number;
    everyMs?: number;
  }) {
    this.cli = opts.cli;
    this.isBusy = opts.isBusy;
    this.settings = opts.settings;
    this.now = opts.now ?? Date.now;
    this.everyMs = opts.everyMs ?? 60_000;
    this.began = this.now();
  }

  /** The bot's computer is in use now: a run, a wake, the live view. */
  used(botId: string): void {
    this.lastUse.set(botId, this.now());
  }

  /** Resolves once the bot's computer isn't being put to sleep, so a new run never lands on a stopping container. */
  async settled(botId: string): Promise<void> {
    await this.stopping.get(botId);
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.check().catch((err: unknown) => console.warn("Couldn't check the bot computers for sleep:", err));
    }, this.everyMs);
    this.timer.unref();
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Stops every running bot container idle at least the setting's time; returns the bots it put to sleep. */
  async check(): Promise<string[]> {
    const minutes = this.settings.get().sleepAfterMinutes;
    if (minutes === null || this.checking) return [];
    this.checking = true;
    try {
      const listed = await this.cli.attempt([
        "ps",
        "--filter",
        "label=smartyprompts.bot",
        "--format",
        '{{.Label "smartyprompts.bot"}}',
      ]);
      if (listed.code !== 0) {
        console.warn(`Couldn't list the bot computers to check for sleep: ${listed.stderr.trim()}`);
        return [];
      }
      const idleFor = minutes * 60_000;
      const asleep: string[] = [];
      for (const botId of listed.stdout.split(/\s+/).filter((id) => /^[a-z0-9-]+$/.test(id))) {
        const last = this.lastUse.get(botId) ?? this.began;
        if (this.isBusy(botId) || this.now() - last < idleFor) continue;
        // Set before any await: a run arriving from here on waits for the stop (see settled).
        const stopped = this.cli.attempt(["stop", "-t", "2", `smartyprompts-${botId}`], 30_000);
        const done = stopped.catch(() => undefined).finally(() => this.stopping.delete(botId));
        this.stopping.set(botId, done);
        const r = await stopped;
        if (r.code === 0) asleep.push(botId);
        else console.warn(`Couldn't put ${botId}'s computer to sleep: ${r.stderr.trim()}`);
      }
      return asleep;
    } finally {
      this.checking = false;
    }
  }
}
