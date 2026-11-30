// Keys and bot secrets where there's no OS keychain (#118): a Linux machine with no Secret Service, like a server or a
// minimal desktop. Values are kept encrypted (AES-256-GCM) in the data folder, under a random key in a file beside
// them, both readable only by the user. That keeps values out of plain text on disk and out of copies that leave the
// key file behind; it doesn't keep them from someone who can read the user's files (docs/platforms/linux.md).
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Entry } from "@napi-rs/keyring";
import { type KeyStore, KeyStoreUnavailableError } from "./keys.ts";
import { type SecretStore, SecretStoreUnavailableError } from "./secrets.ts";
import type { ProviderId } from "./types.ts";

type Values = Record<string, Record<string, string>>;

const STORE = "store.json";
const KEY = "store.key";

/** Values by namespace and account, encrypted in `dir`. Every change is written at once, atomically. */
export class SecretFile {
  private readonly dir: string;
  private values: Values | undefined;
  private key: Buffer | undefined;

  constructor(dir: string) {
    this.dir = dir;
  }

  get(ns: string, account: string): string | undefined {
    return this.load()[ns]?.[account];
  }

  set(ns: string, account: string, value: string): void {
    const values = this.load();
    values[ns] = { ...values[ns], [account]: value };
    this.save(values);
  }

  delete(ns: string, account: string): void {
    const values = this.load();
    if (values[ns]?.[account] === undefined) return;
    const { [account]: _gone, ...rest } = values[ns];
    values[ns] = rest;
    this.save(values);
  }

  /** Read once; a file that can't be read is an error, never an empty store that the next save would overwrite. */
  private load(): Values {
    if (this.values) return this.values;
    const file = join(this.dir, STORE);
    if (!existsSync(file)) {
      this.values = {};
      return this.values;
    }
    try {
      const box = JSON.parse(readFileSync(file, "utf8")) as {
        v?: unknown;
        iv?: unknown;
        tag?: unknown;
        data?: unknown;
      };
      if (box.v !== 1 || typeof box.iv !== "string" || typeof box.tag !== "string" || typeof box.data !== "string") {
        throw new Error("it isn't in a form this app knows");
      }
      const decipher = createDecipheriv("aes-256-gcm", this.keyFor(false), Buffer.from(box.iv, "base64"));
      decipher.setAuthTag(Buffer.from(box.tag, "base64"));
      const plain = Buffer.concat([decipher.update(Buffer.from(box.data, "base64")), decipher.final()]);
      const parsed = JSON.parse(plain.toString("utf8")) as unknown;
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
        throw new Error("its contents are damaged");
      this.values = parsed as Values;
      return this.values;
    } catch (err) {
      throw new Error(
        `The saved keys in ${this.dir} can't be read (${err instanceof Error ? err.message : String(err)}).`,
      );
    }
  }

  private save(values: Values): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    chmodSync(this.dir, 0o700);
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.keyFor(true), iv);
    const data = Buffer.concat([cipher.update(JSON.stringify(values), "utf8"), cipher.final()]);
    const box = {
      v: 1,
      iv: iv.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
      data: data.toString("base64"),
    };
    const file = join(this.dir, STORE);
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(box), { mode: 0o600 });
    renameSync(temp, file);
    this.values = values;
  }

  /** The store's key: made on first save; a store without one can't be read. */
  private keyFor(create: boolean): Buffer {
    if (this.key) return this.key;
    const file = join(this.dir, KEY);
    if (existsSync(file)) {
      const key = Buffer.from(readFileSync(file, "utf8").trim(), "base64");
      if (key.length !== 32) throw new Error("its key file is damaged");
      this.key = key;
      return key;
    }
    if (!create) throw new Error("its key file is missing");
    const key = randomBytes(32);
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    // wx: never replace a key that another process wrote in the meantime.
    writeFileSync(file, key.toString("base64"), { mode: 0o600, flag: "wx" });
    this.key = key;
    return key;
  }
}

/** Provider keys in the file. Errors become the store's own "unavailable" error, which the API reports. */
export class FileKeyStore implements KeyStore {
  private readonly file: SecretFile;

  constructor(file: SecretFile) {
    this.file = file;
  }

  get(provider: ProviderId): string | undefined {
    try {
      return this.file.get("keys", provider);
    } catch (err) {
      console.warn(`Couldn't read the ${provider} key; using the environment instead. (${message(err)})`);
      return undefined;
    }
  }

  set(provider: ProviderId, key: string): void {
    try {
      this.file.set("keys", provider, key);
    } catch (err) {
      throw new KeyStoreUnavailableError(`Couldn't save the key: ${message(err)}`);
    }
  }

  delete(provider: ProviderId): void {
    try {
      this.file.delete("keys", provider);
    } catch (err) {
      throw new KeyStoreUnavailableError(`Couldn't remove the key: ${message(err)}`);
    }
  }
}

/** Bot secrets in the file. */
export class FileSecretStore implements SecretStore {
  private readonly file: SecretFile;

  constructor(file: SecretFile) {
    this.file = file;
  }

  get(account: string): string | undefined {
    try {
      return this.file.get("bot-secrets", account);
    } catch (err) {
      console.warn(`Couldn't read a bot secret (${account}). (${message(err)})`);
      return undefined;
    }
  }

  set(account: string, value: string): void {
    try {
      this.file.set("bot-secrets", account, value);
    } catch (err) {
      throw new SecretStoreUnavailableError(`Couldn't save the secret: ${message(err)}`);
    }
  }

  delete(account: string): void {
    try {
      this.file.delete("bot-secrets", account);
    } catch (err) {
      throw new SecretStoreUnavailableError(`Couldn't remove the secret: ${message(err)}`);
    }
  }
}

export type SecretBackend = "keychain" | "file";

/**
 * Where keys and secrets go: SECRET_STORE decides when it's set; otherwise the OS keychain, except on Linux when
 * there isn't one (the probe throws), where it's the file.
 */
export function chooseSecretBackend(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  probe: () => void,
): { backend: SecretBackend; why: string } {
  const asked = env.SECRET_STORE?.trim().toLowerCase();
  if (asked === "keychain" || asked === "file") return { backend: asked, why: "SECRET_STORE says so" };
  if (platform !== "linux") return { backend: "keychain", why: "the OS keychain" };
  try {
    probe();
    return { backend: "keychain", why: "the Secret Service" };
  } catch (err) {
    return { backend: "file", why: `no Secret Service (${message(err)})` };
  }
}

/** Reads an entry that doesn't exist: fine with a keychain, an error without one. */
export function probeKeychain(): void {
  new Entry("smarty-prompts", "probe").getPassword();
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
