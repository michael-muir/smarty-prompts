// The sandbox provider registry (#170): which providers this gateway has, each bot's choice, moving a bot between
// them with its files, and the cloud vendors' API keys in the secret store.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { checkBotId } from "../computer.ts";
import type { SecretStore } from "../secrets.ts";
import type { RunComputer, RunPlace, RunRemote } from "../types.ts";
import type { SandboxHandle, SandboxProvider, SandboxProviderId } from "./types.ts";
import { switchProvider, type WorkspaceStore } from "./workspaces.ts";

export const SANDBOX_VENDORS = ["boat", "daytona", "e2b"] as const;
export type SandboxVendor = (typeof SANDBOX_VENDORS)[number];

export const isSandboxVendor = (v: unknown): v is SandboxVendor =>
  typeof v === "string" && (SANDBOX_VENDORS as readonly string[]).includes(v);

/** Where a vendor's key is kept in the secret store. */
export const sandboxKeyAccount = (v: SandboxVendor) => `sandbox.${v}`;

const LABELS: Record<SandboxProviderId, string> = {
  docker: "Docker or Podman",
  local: "This computer's folder",
  boat: "Boat",
  daytona: "Daytona",
  e2b: "E2B",
};

/** The plain error for a cloud provider without a key. */
export const missingKeyMessage = (v: SandboxVendor) => {
  const name = LABELS[v];
  return `Add ${v === "e2b" ? "an" : "a"} ${name} API key in Settings to use ${name} sandboxes.`;
};

export interface SandboxOption {
  id: SandboxProviderId;
  label: string;
  needsKey: boolean;
  hasKey: boolean;
}

/** A choice the user can fix (unknown provider, missing key). */
export class SandboxChoiceError extends Error {}
/** The bot is already moving. */
export class SandboxBusyError extends Error {}

export class SandboxRegistry {
  readonly defaultId: SandboxProviderId;
  private readonly providers = new Map<SandboxProviderId, SandboxProvider>();
  private readonly secrets: SecretStore;
  private readonly store: WorkspaceStore;
  private readonly file: string;
  private choices: Record<string, SandboxProviderId> = {};
  private readonly moving = new Set<string>();
  private readonly computerFor: ((p: SandboxProvider, h: SandboxHandle) => RunComputer | undefined) | undefined;

  constructor(opts: {
    dataDir: string;
    providers: readonly SandboxProvider[];
    secrets: SecretStore;
    store: WorkspaceStore;
    /** A cloud sandbox's screen and browser for runs, when its provider has a desktop (#170). */
    computerFor?: (p: SandboxProvider, h: SandboxHandle) => RunComputer | undefined;
  }) {
    this.computerFor = opts.computerFor;
    for (const p of opts.providers) this.providers.set(p.id, p);
    this.defaultId = this.providers.has("docker") ? "docker" : "local";
    if (!this.providers.has(this.defaultId))
      throw new Error(`The sandbox registry needs the ${this.defaultId} provider`);
    this.secrets = opts.secrets;
    this.store = opts.store;
    this.file = join(opts.dataDir, "sandbox-choices.json");
    if (existsSync(this.file)) {
      try {
        const parsed: unknown = JSON.parse(readFileSync(this.file, "utf8"));
        if (typeof parsed === "object" && parsed !== null) {
          for (const [bot, id] of Object.entries(parsed)) {
            if (typeof id === "string" && this.isId(id)) this.choices[bot] = id;
          }
        }
      } catch (err) {
        console.warn(`Couldn't read ${this.file}; bots use the default sandbox`, err);
      }
    }
  }

  private isId(id: string): id is SandboxProviderId {
    return Object.hasOwn(LABELS, id);
  }

  hasKey(v: SandboxVendor): boolean {
    return Boolean(this.secrets.get(sandboxKeyAccount(v)));
  }

  /** The providers on this gateway, with whether each needs and has a key (never the key). */
  options(): SandboxOption[] {
    return [...this.providers.keys()].map((id) => ({
      id,
      label: LABELS[id],
      needsKey: isSandboxVendor(id),
      hasKey: isSandboxVendor(id) ? this.hasKey(id) : false,
    }));
  }

  /** The bot's provider: its saved choice while that provider is here, the default otherwise. */
  choiceOf(botId: string): SandboxProviderId {
    const id = this.choices[botId];
    return id && this.providers.has(id) ? id : this.defaultId;
  }

  providerOf(botId: string): SandboxProvider {
    const p = this.providers.get(this.choiceOf(botId));
    if (!p) throw new Error(`No ${this.choiceOf(botId)} sandbox provider`);
    return p;
  }

  /** Moves the bot to `id` with its files; the choice is saved only once the move worked. */
  async choose(botId: string, id: string, signal: AbortSignal): Promise<SandboxProviderId> {
    checkBotId(botId);
    const to = this.isId(id) ? this.providers.get(id) : undefined;
    if (!to) throw new SandboxChoiceError(`The ${id} sandbox isn't available on this gateway.`);
    if (isSandboxVendor(to.id) && !this.hasKey(to.id)) throw new SandboxChoiceError(missingKeyMessage(to.id));
    const from = this.providerOf(botId);
    if (from.id === to.id) return to.id;
    if (this.moving.has(botId)) throw new SandboxBusyError("This bot's computer is already moving.");
    this.moving.add(botId);
    try {
      await switchProvider(botId, from, to, this.store, signal);
      this.save(botId, to.id);
      return to.id;
    } finally {
      this.moving.delete(botId);
    }
  }

  /** Whether the bot's computer is a cloud sandbox, where agent CLIs can't run. */
  isCloud(botId: string): boolean {
    return isSandboxVendor(this.choiceOf(botId));
  }

  /**
   * Where the bot's next run works (#170). Undefined on docker: the container computer of #100 runs it as before. The
   * local folder is the store's own folder. A cloud sandbox is woken, its tools go through the provider, and its files
   * are copied back to the store when the run ends (`done`), so the app sees them.
   */
  async placeFor(botId: string, signal: AbortSignal): Promise<RunPlace | undefined> {
    const provider = this.providerOf(botId);
    if (provider.id === "docker") return undefined;
    const h = await provider.ensure(botId, signal);
    if (!isSandboxVendor(provider.id)) return { workspaceDir: h.workspaceDir, done: async () => {} };
    const remote: RunRemote = {
      label: LABELS[provider.id],
      exec: (argv, opts, out, s) =>
        provider.exec(h, { argv, timeoutMs: opts.timeoutMs, ...(opts.env ? { env: opts.env } : {}) }, out, s),
      read: (path, s) => provider.files.read(h, path, s),
      write: (path, data, s) => provider.files.write(h, path, data, s),
      list: (path, s) => provider.files.list(h, path, s),
    };
    const computer = provider.desktop ? this.computerFor?.(provider, h) : undefined;
    return {
      workspaceDir: this.store.dirOf(botId),
      remote,
      ...(computer ? { computer } : {}),
      done: (s) => this.store.exportFrom(provider, h, s),
    };
  }

  /**
   * The bot's desktop when its cloud sandbox has one (#170), for the screen gateway; undefined when the bot's computer
   * isn't such a sandbox.
   */
  async cloudDesktop(botId: string, signal: AbortSignal) {
    const provider = this.providerOf(botId);
    if (!isSandboxVendor(provider.id)) return undefined;
    if (!provider.desktop) throw new Error(`${LABELS[provider.id]} sandboxes have no desktop yet.`);
    return provider.desktop.liveSession(await provider.ensure(botId, signal), signal);
  }

  setKey(v: SandboxVendor, key: string): void {
    this.secrets.set(sandboxKeyAccount(v), key);
  }

  removeKey(v: SandboxVendor): void {
    this.secrets.delete(sandboxKeyAccount(v));
  }

  private save(botId: string, id: SandboxProviderId): void {
    const next = { ...this.choices, [botId]: id };
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(next, null, 2));
    renameSync(tmp, this.file);
    this.choices = next;
  }
}
