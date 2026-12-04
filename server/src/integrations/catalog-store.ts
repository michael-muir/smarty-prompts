// Connections to apps from the optional catalogs (#173, Composio and Pipedream): <dataDir>/catalog-connections.json,
// with no credentials in it, plus helpers both providers share.
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { redact } from "../secrets.ts";

export interface CatalogConnection {
  id: string;
  provider: "composio" | "pipedream";
  /** The app's slug in that catalog. */
  app: string;
  /** The account label. */
  name: string;
  /** Composio's connected account id, or Pipedream's account id (apn_…) once it exists. */
  remoteId?: string;
  /** The bots allowed to use it; every bot when absent. */
  bots?: string[];
  /** Shared with the team (#309): members' runs may use it. Only the team owner's runs when absent. */
  shared?: boolean;
}

interface SavedFile {
  /** One id for this install, used as the catalogs' user id. */
  userId: string;
  connections: CatalogConnection[];
}

export class CatalogConnectionStore {
  private readonly file: string;
  private data: SavedFile;

  constructor(dataDir: string) {
    this.file = join(dataDir, "catalog-connections.json");
    this.data = existsSync(this.file)
      ? (JSON.parse(readFileSync(this.file, "utf8")) as SavedFile)
      : { userId: `smarty-${randomUUID()}`, connections: [] };
  }

  get userId(): string {
    return this.data.userId;
  }

  get(id: string): CatalogConnection | undefined {
    return this.data.connections.find((c) => c.id === id);
  }

  list(): CatalogConnection[] {
    return [...this.data.connections];
  }

  add(c: Omit<CatalogConnection, "id">): CatalogConnection {
    const saved = { ...c, id: randomUUID() };
    this.data = { ...this.data, connections: [...this.data.connections, saved] };
    this.save();
    return saved;
  }

  update(id: string, change: Partial<Omit<CatalogConnection, "id" | "provider">>): CatalogConnection {
    const current = this.get(id);
    if (!current) throw new Error("There's no such connection.");
    const next = { ...current, ...change };
    this.data = { ...this.data, connections: this.data.connections.map((c) => (c.id === id ? next : c)) };
    this.save();
    return next;
  }

  remove(id: string): void {
    this.data = { ...this.data, connections: this.data.connections.filter((c) => c.id !== id) };
    this.save();
  }

  private save(): void {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    renameSync(tmp, this.file);
  }
}

export const MAX_APPS = 500;
export const MAX_APP_TOOLS = 200;
export const MAX_RESULT = 30_000;

export type Json = Record<string, unknown>;
export const isRecord = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
export const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** A result as text: credentials cut out, then cut to a size a model can take. */
export function resultText(value: unknown, secrets: readonly (string | undefined)[]): string {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? null);
  const named = Object.fromEntries(secrets.flatMap((s, i) => (s ? [[`KEY_${i}`, s]] : [])));
  const clean = redact(text, named);
  return clean.length > MAX_RESULT ? `${clean.slice(0, MAX_RESULT)}\n… (cut)` : clean;
}

/** A tool name the models accept. */
export const safeToolName = (raw: string) =>
  raw
    .replace(/[^A-Za-z0-9_-]+/g, "_")
    .replace(/_+/g, "_")
    .slice(0, 64) || "tool";
