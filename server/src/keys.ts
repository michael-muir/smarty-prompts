// API keys for providers: kept in the OS keychain (Windows Credential Manager, macOS Keychain, Linux Secret
// Service), with the provider's environment variable as a fallback. Keys never go to files, logs or responses.
import { keychainEntry } from "./keychain.ts";
import type { KeySource, ProviderId } from "./types.ts";

export type { KeySource };

const SERVICE = "smarty-prompts";
/** Earlier service names. A key found under one is moved to SERVICE the first time it's read. */
// legacy-name: the app's working name, read only to move saved keys.
const LEGACY_SERVICES = ["grokbot-clone"];

/** The environment variables each provider's key can come from, in order. Providers not listed take no key. */
export const KEY_ENV: Partial<Record<ProviderId, string[]>> = {
  claude: ["ANTHROPIC_API_KEY"],
  openai: ["OPENAI_API_KEY"],
  xai: ["XAI_API_KEY"],
  openrouter: ["OPENROUTER_API_KEY"],
  gemini: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
  // Local servers work without a key, but take one when they sit behind an auth proxy.
  ollama: ["OLLAMA_API_KEY"],
  lmstudio: ["LMSTUDIO_API_KEY"],
};

const OPTIONAL_KEY: ProviderId[] = ["ollama", "lmstudio"];

/** The provider can use a key (required or optional). */
export const acceptsKey = (provider: ProviderId): boolean => provider in KEY_ENV;
/** The provider can't run without a key. */
export const needsKey = (provider: ProviderId): boolean => acceptsKey(provider) && !OPTIONAL_KEY.includes(provider);

export interface KeyStore {
  get(provider: ProviderId): string | undefined;
  set(provider: ProviderId, key: string): void;
  delete(provider: ProviderId): void;
}

export class KeyStoreUnavailableError extends Error {}

export class KeychainKeyStore implements KeyStore {
  /** Failures already logged, so a missing keychain doesn't flood the log but a new kind of failure still shows. */
  private readonly logged = new Set<string>();
  private readonly service: string;

  private readonly legacy: readonly string[];

  /**
   * `service` is the keychain entry's service name; tests use their own so they never touch real keys.
   * `legacy` lists older service names whose keys are moved over on first read.
   */
  constructor(service = SERVICE, legacy: readonly string[] = service === SERVICE ? LEGACY_SERVICES : []) {
    this.service = service;
    this.legacy = legacy;
  }

  get(provider: ProviderId): string | undefined {
    let current: string | null;
    try {
      current = keychainEntry(this.service, provider).getPassword();
    } catch (err) {
      // E.g. no Secret Service on a Linux server, or access denied: fall back to env, and say so (never the key).
      const reason = message(err);
      const seen = `${provider}: ${reason}`;
      if (!this.logged.has(seen)) {
        this.logged.add(seen);
        console.warn(
          `Couldn't read the ${provider} key from the OS keychain; using the environment instead. (${reason})`,
        );
      }
      return undefined;
    }
    return current ?? this.moveLegacy(provider);
  }

  set(provider: ProviderId, key: string): void {
    try {
      keychainEntry(this.service, provider).setPassword(key);
    } catch (err) {
      throw new KeyStoreUnavailableError(`Couldn't save the key in the OS keychain: ${message(err)}`);
    }
  }

  delete(provider: ProviderId): void {
    try {
      keychainEntry(this.service, provider).deletePassword();
    } catch (err) {
      throw new KeyStoreUnavailableError(`Couldn't remove the key from the OS keychain: ${message(err)}`);
    }
    // A removed key must not come back from an old name that was never read: a failure here is a failed delete.
    for (const old of this.legacy) {
      try {
        if (keychainEntry(old, provider).getPassword()) keychainEntry(old, provider).deletePassword();
      } catch (err) {
        throw new KeyStoreUnavailableError(`Couldn't remove the key from the OS keychain: ${message(err)}`);
      }
    }
    this.legacyChecked.add(provider);
  }

  /** Providers whose old names have been looked at already: checked once per process, not on every request. */
  private readonly legacyChecked = new Set<ProviderId>();

  /**
   * A key still under an old service name: copied to the current one, then removed from the old. The key is
   * returned even if copying or cleaning up fails (that's logged), since the user did save it.
   */
  private moveLegacy(provider: ProviderId): string | undefined {
    if (this.legacyChecked.has(provider)) return undefined;
    this.legacyChecked.add(provider);
    for (const old of this.legacy) {
      let key: string | null;
      try {
        key = keychainEntry(old, provider).getPassword();
      } catch (err) {
        console.warn(`Couldn't check the ${provider} key saved under "${old}" in the OS keychain. (${message(err)})`);
        continue;
      }
      if (!key) continue;
      try {
        keychainEntry(this.service, provider).setPassword(key);
        keychainEntry(old, provider).deletePassword();
      } catch (err) {
        // Still usable; the move is tried again next time the gateway starts.
        console.warn(`Couldn't move the ${provider} key from "${old}" in the OS keychain. (${message(err)})`);
        this.legacyChecked.delete(provider);
      }
      return key;
    }
    return undefined;
  }
}

export class MemoryKeyStore implements KeyStore {
  private readonly keys = new Map<ProviderId, string>();

  get(provider: ProviderId): string | undefined {
    return this.keys.get(provider);
  }

  set(provider: ProviderId, key: string): void {
    this.keys.set(provider, key);
  }

  delete(provider: ProviderId): void {
    this.keys.delete(provider);
  }
}

/** Where providers get their keys: the key store first, then the environment. Read on every call, never cached. */
export class Credentials {
  private readonly store: KeyStore;
  private readonly env: NodeJS.ProcessEnv;

  constructor(store: KeyStore, env: NodeJS.ProcessEnv = process.env) {
    this.store = store;
    this.env = env;
  }

  key(provider: ProviderId): string | undefined {
    return this.lookup(provider)?.key;
  }

  source(provider: ProviderId): KeySource | undefined {
    return this.lookup(provider)?.source;
  }

  /** The variable a user can set instead of saving a key, for error messages. */
  envName(provider: ProviderId): string | undefined {
    return KEY_ENV[provider]?.[0];
  }

  set(provider: ProviderId, key: string): void {
    this.store.set(provider, key);
  }

  delete(provider: ProviderId): void {
    this.store.delete(provider);
  }

  private lookup(provider: ProviderId): { key: string; source: KeySource } | undefined {
    const names = KEY_ENV[provider];
    if (!names) return undefined;
    const stored = this.store.get(provider);
    if (stored) return { key: stored, source: "keychain" };
    for (const name of names) {
      const value = this.env[name];
      if (value) return { key: value, source: "env" };
    }
    return undefined;
  }
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
