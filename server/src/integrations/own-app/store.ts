// Connections made with the person's own OAuth app (#289, #290): listed in <dataDir>/own-apps.json; the client
// secret and the tokens in the secret store (the keychain or the encrypted file), never in the file.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ChunkedSecrets } from "../../connectors/store.ts";
import type { SecretStore } from "../../secrets.ts";
import type { SavedTokens } from "./oauth.ts";

export type OwnAppService = "google" | "microsoft";
/** Tool groups, each with its own scopes: only the ones chosen are asked for. */
export type OwnAppGroup = "mail" | "calendar" | "files";
export const OWN_APP_GROUPS: readonly OwnAppGroup[] = ["mail", "calendar", "files"];

export interface OwnAppConnection {
  id: string;
  service: OwnAppService;
  /** "Google (work)". */
  name: string;
  clientId: string;
  groups: OwnAppGroup[];
  /** The signed-in address, once known. */
  account?: string;
  /** The bots allowed to use it; every bot when absent. */
  bots?: string[];
  /** Shared with the team (#309): members' runs may use it. Only the team owner's runs when absent. */
  shared?: boolean;
  createdAt: string;
}

const secretKey = (id: string, what: "client-secret" | "tokens") => `own-app:${id}:${what}`;

export class OwnAppStore {
  private readonly file: string;
  private readonly secrets: ChunkedSecrets;
  private items: OwnAppConnection[];

  constructor(dataDir: string, secrets: SecretStore) {
    mkdirSync(dataDir, { recursive: true });
    this.file = join(dataDir, "own-apps.json");
    this.secrets = new ChunkedSecrets(secrets);
    this.items = existsSync(this.file) ? (JSON.parse(readFileSync(this.file, "utf8")) as OwnAppConnection[]) : [];
  }

  list(service?: OwnAppService): OwnAppConnection[] {
    return this.items.filter((c) => !service || c.service === service);
  }

  get(id: string): OwnAppConnection | undefined {
    return this.items.find((c) => c.id === id);
  }

  add(c: Omit<OwnAppConnection, "id" | "createdAt">, clientSecret: string | undefined): OwnAppConnection {
    const saved: OwnAppConnection = { ...c, id: randomUUID(), createdAt: new Date().toISOString() };
    if (clientSecret) this.secrets.set(secretKey(saved.id, "client-secret"), clientSecret);
    this.items = [...this.items, saved];
    try {
      this.save();
    } catch (err) {
      this.items = this.items.filter((x) => x.id !== saved.id);
      this.secrets.delete(secretKey(saved.id, "client-secret"));
      throw err;
    }
    return saved;
  }

  update(id: string, patch: { account?: string; bots?: string[] | null; shared?: boolean }): OwnAppConnection {
    const current = this.get(id);
    if (!current) throw new Error("There's no such connection.");
    const { bots: _old, shared: _shared, ...rest } = current;
    const bots = patch.bots === undefined ? current.bots : (patch.bots ?? undefined);
    const shared = patch.shared ?? current.shared;
    const next: OwnAppConnection = {
      ...rest,
      ...(patch.account !== undefined ? { account: patch.account } : {}),
      ...(bots ? { bots } : {}),
      ...(shared ? { shared } : {}),
    };
    this.items = this.items.map((c) => (c.id === id ? next : c));
    this.save();
    return next;
  }

  remove(id: string): void {
    this.items = this.items.filter((c) => c.id !== id);
    this.save();
    this.secrets.delete(secretKey(id, "client-secret"));
    this.secrets.delete(secretKey(id, "tokens"));
  }

  clientSecret(id: string): string | undefined {
    return this.secrets.get(secretKey(id, "client-secret"));
  }

  tokens(id: string): SavedTokens | undefined {
    const raw = this.secrets.get(secretKey(id, "tokens"));
    if (!raw) return undefined;
    try {
      return JSON.parse(raw) as SavedTokens;
    } catch (err) {
      console.warn(`the saved sign-in for connection ${id} can't be read`, err instanceof Error ? err.message : err);
      return undefined;
    }
  }

  setTokens(id: string, tokens: SavedTokens): void {
    this.secrets.set(secretKey(id, "tokens"), JSON.stringify(tokens));
  }

  dropTokens(id: string): void {
    this.secrets.delete(secretKey(id, "tokens"));
  }

  private save(): void {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.items, null, 2));
    renameSync(tmp, this.file);
  }
}
