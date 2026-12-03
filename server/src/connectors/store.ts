// Connected apps saved to <dataDir>/connectors.json (#34); their secret values (environment, headers, sign-in) in the
// secret store, never in the file.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type SecretStore, secretNameProblem } from "../secrets.ts";
import { type DataOwner, owns } from "../teams/owner.ts";
import type { Connector, ConnectorChange, NewConnector, ToolPermission } from "../types.ts";

export const MAX_CONNECTOR_NAME = 60;
const MAX_VALUE = 10_000;
const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;

/** A change the store refuses, with a message for the user. */
export class ConnectorError extends Error {}

/**
 * A secret too long for one keychain entry (Windows holds about 1,280 characters in one), split over several:
 * `<account>#n` holds how many parts, `<account>#0`… the parts.
 */
export class ChunkedSecrets {
  private readonly store: SecretStore;
  static readonly CHUNK = 1000;

  constructor(store: SecretStore) {
    this.store = store;
  }

  get(account: string): string | undefined {
    const count = Number(this.store.get(`${account}#n`));
    if (!Number.isInteger(count) || count < 1) return undefined;
    const parts: string[] = [];
    for (let i = 0; i < count; i++) {
      const part = this.store.get(`${account}#${i}`);
      if (part === undefined) return undefined;
      parts.push(part);
    }
    return parts.join("");
  }

  set(account: string, value: string): void {
    // The old value goes first: a shorter one would leave parts of it behind.
    this.delete(account);
    const count = Math.max(1, Math.ceil(value.length / ChunkedSecrets.CHUNK));
    for (let i = 0; i < count; i++) {
      this.store.set(`${account}#${i}`, value.slice(i * ChunkedSecrets.CHUNK, (i + 1) * ChunkedSecrets.CHUNK));
    }
    // The count last: a value half written reads as none.
    this.store.set(`${account}#n`, String(count));
  }

  delete(account: string): void {
    const count = Number(this.store.get(`${account}#n`));
    if (!Number.isInteger(count) || count < 1) return;
    this.store.delete(`${account}#n`);
    for (let i = 0; i < count; i++) this.store.delete(`${account}#${i}`);
  }
}

/** The parts of a connector's sign-in, each kept on its own. */
export const OAUTH_PARTS = ["tokens", "client", "verifier", "discovery"] as const;
export type OAuthPart = (typeof OAUTH_PARTS)[number];

const envAccount = (id: string, name: string) => `connector-env:${id}/${name}`;
const headerAccount = (id: string, name: string) => `connector-header:${id}/${name}`;
const oauthAccount = (id: string, part: OAuthPart) => `connector-oauth:${id}:${part}`;

export class ConnectorStore {
  private readonly file: string;
  private readonly secrets: SecretStore;
  private readonly chunks: ChunkedSecrets;
  private readonly connectors = new Map<string, Connector>();
  readonly dataDir: string;

  constructor(dataDir: string, secrets: SecretStore) {
    mkdirSync(dataDir, { recursive: true });
    this.dataDir = dataDir;
    this.file = join(dataDir, "connectors.json");
    this.secrets = secrets;
    this.chunks = new ChunkedSecrets(secrets);
    if (existsSync(this.file)) {
      const saved = JSON.parse(readFileSync(this.file, "utf8")) as { connectors?: Connector[] };
      for (const c of saved.connectors ?? []) this.connectors.set(c.id, c);
    }
  }

  list(): Connector[] {
    return [...this.connectors.values()];
  }

  get(id: string): Connector | undefined {
    return this.connectors.get(id);
  }

  /** The enabled connectors a bot gets; on a team only those of `owner`, who started the run (#285). */
  forBot(botId: string, owner?: DataOwner): Connector[] {
    return this.list().filter(
      (c) => c.enabled && (c.bots === "all" || c.bots.includes(botId)) && owns(owner, c.personId),
    );
  }

  /** A new connected app; on a team it is `personId`'s alone (#285). */
  create(input: NewConnector, personId?: string): Connector {
    const name = cleanName(input.name);
    const id = randomUUID();
    const env = checkValues(input.env ?? {}, "env");
    const headers = checkValues(input.headers ?? {}, "header");
    const t = input.transport;
    const transport: Connector["transport"] =
      t.kind === "command"
        ? {
            kind: "command",
            command: cleanCommand(t.command),
            args: cleanArgs(t.args ?? []),
            envNames: Object.keys(env),
          }
        : { kind: "url", url: cleanUrl(t.url), headerNames: Object.keys(headers) };
    if (transport.kind === "command" && Object.keys(headers).length > 0) {
      throw new ConnectorError("Headers are for apps reached by a URL.");
    }
    if (transport.kind === "url" && Object.keys(env).length > 0) {
      throw new ConnectorError("Environment variables are for apps started by a command.");
    }
    const connector: Connector = {
      id,
      ...(personId ? { personId } : {}),
      name,
      ...(input.catalogId ? { catalogId: input.catalogId } : {}),
      transport,
      enabled: true,
      bots: cleanBots(input.bots ?? "all"),
      permissions: {},
      createdAt: Date.now(),
    };
    for (const [k, v] of Object.entries(env)) this.secrets.set(envAccount(id, k), v);
    for (const [k, v] of Object.entries(headers)) this.secrets.set(headerAccount(id, k), v);
    this.connectors.set(id, connector);
    this.save();
    return connector;
  }

  update(id: string, change: ConnectorChange): Connector {
    const c = this.connectors.get(id);
    if (!c) throw new ConnectorError("There's no such app.");
    const next: Connector = { ...c, permissions: { ...c.permissions } };
    if (change.name !== undefined) next.name = cleanName(change.name);
    if (change.enabled !== undefined) next.enabled = change.enabled;
    if (change.bots !== undefined) next.bots = cleanBots(change.bots);
    for (const [tool, p] of Object.entries(change.permissions ?? {})) {
      if (p === null) delete next.permissions[tool];
      else next.permissions[tool] = p;
    }
    // New environment or headers: the names given are the set from now on; "" keeps a saved value.
    // Everything is checked before the secret store is touched, so a refused change leaves what was saved.
    const plan = (given: Record<string, string>, kind: "env" | "header", saved: string[]) => {
      const values = checkValues(given, kind, true);
      for (const [name, value] of Object.entries(values)) {
        if (value === "" && !saved.includes(name)) throw new ConnectorError(`Give ${name} a value.`);
      }
      return { values, saved, account: kind === "env" ? envAccount : headerAccount };
    };
    const apply = ({ values, saved, account }: ReturnType<typeof plan>) => {
      for (const name of saved) if (!(name in values)) this.secrets.delete(account(id, name));
      for (const [name, value] of Object.entries(values)) if (value !== "") this.secrets.set(account(id, name), value);
      return Object.keys(values);
    };
    const t = next.transport;
    if (change.env !== undefined && t.kind !== "command") {
      throw new ConnectorError("Environment variables are for apps started by a command.");
    }
    if (change.headers !== undefined && t.kind !== "url")
      throw new ConnectorError("Headers are for apps reached by a URL.");
    const envPlan = change.env !== undefined && t.kind === "command" ? plan(change.env, "env", t.envNames) : undefined;
    const headerPlan =
      change.headers !== undefined && t.kind === "url" ? plan(change.headers, "header", t.headerNames) : undefined;
    if (envPlan && t.kind === "command") next.transport = { ...t, envNames: apply(envPlan) };
    if (headerPlan && t.kind === "url") next.transport = { ...t, headerNames: apply(headerPlan) };
    this.connectors.set(id, next);
    this.save();
    return next;
  }

  /** Removes a connector with every secret it has. One the store won't drop is logged: nothing uses it any more. */
  remove(id: string): void {
    const c = this.connectors.get(id);
    if (!c) throw new ConnectorError("There's no such app.");
    this.connectors.delete(id);
    this.save();
    const quietly = (fn: () => void, what: string) => {
      try {
        fn();
      } catch (err) {
        console.warn(`Couldn't remove ${what} of the app ${id}:`, err instanceof Error ? err.message : err);
      }
    };
    if (c.transport.kind === "command") {
      for (const n of c.transport.envNames) quietly(() => this.secrets.delete(envAccount(id, n)), `the variable ${n}`);
    } else {
      for (const n of c.transport.headerNames)
        quietly(() => this.secrets.delete(headerAccount(id, n)), `the header ${n}`);
    }
    for (const part of OAUTH_PARTS) quietly(() => this.chunks.delete(oauthAccount(id, part)), `its sign-in (${part})`);
  }

  /** A command connector's environment values. */
  env(c: Connector): Record<string, string> {
    if (c.transport.kind !== "command") return {};
    return values(c.transport.envNames, (n) => this.secrets.get(envAccount(c.id, n)));
  }

  /** A URL connector's header values. */
  headers(c: Connector): Record<string, string> {
    if (c.transport.kind !== "url") return {};
    return values(c.transport.headerNames, (n) => this.secrets.get(headerAccount(c.id, n)));
  }

  oauth(id: string, part: OAuthPart): unknown {
    const raw = this.chunks.get(oauthAccount(id, part));
    if (raw === undefined) return undefined;
    try {
      return JSON.parse(raw);
    } catch {
      console.warn(`The app ${id}'s saved sign-in (${part}) couldn't be read; it's dropped.`);
      return undefined;
    }
  }

  setOAuth(id: string, part: OAuthPart, value: unknown): void {
    this.chunks.set(oauthAccount(id, part), JSON.stringify(value));
  }

  dropOAuth(id: string, parts: readonly OAuthPart[] = OAUTH_PARTS): void {
    for (const part of parts) this.chunks.delete(oauthAccount(id, part));
  }

  /** The folder a command connector runs in. */
  workDir(id: string): string {
    const dir = join(this.dataDir, "connectors", id);
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  private save(): void {
    const temp = `${this.file}.tmp`;
    writeFileSync(temp, JSON.stringify({ connectors: this.list() }, null, 2));
    renameSync(temp, this.file);
  }
}

/** A tool's permission: the user's own setting, else allow for a read-only tool and ask for the rest. */
export function permissionFor(c: Connector, tool: string, readOnly: boolean): ToolPermission {
  return c.permissions[tool] ?? (readOnly ? "allow" : "ask");
}

function values(names: string[], read: (name: string) => string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const n of names) {
    const v = read(n);
    if (v !== undefined) out[n] = v;
  }
  return out;
}

function cleanName(v: unknown): string {
  const name = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
  if (name === "") throw new ConnectorError("Give the app a name.");
  if (name.length > MAX_CONNECTOR_NAME) {
    throw new ConnectorError(`An app's name can be ${MAX_CONNECTOR_NAME} characters at most.`);
  }
  return name;
}

function cleanCommand(v: unknown): string {
  const command = typeof v === "string" ? v.trim() : "";
  if (command === "") throw new ConnectorError("Give the command that starts the app's MCP server.");
  if (command.length > 1000) throw new ConnectorError("The command is too long.");
  return command;
}

function cleanArgs(v: unknown): string[] {
  if (!Array.isArray(v) || !v.every((a) => typeof a === "string" && a.length <= 2000) || v.length > 100) {
    throw new ConnectorError("The arguments must be a list of text.");
  }
  return v as string[];
}

/** https anywhere; http only on this computer. */
function cleanUrl(v: unknown): string {
  let url: URL;
  try {
    url = new URL(typeof v === "string" ? v.trim() : "");
  } catch {
    throw new ConnectorError("Give the app's MCP URL, like https://mcp.example.com/mcp.");
  }
  const local = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new ConnectorError("The URL must start with https:// (http:// only for this computer).");
  }
  if (url.username || url.password) throw new ConnectorError("Put sign-in details in a header, not in the URL.");
  return url.toString();
}

function cleanBots(v: unknown): "all" | string[] {
  if (v === "all") return "all";
  if (Array.isArray(v) && v.every((b) => typeof b === "string" && b !== "") && v.length <= 500) return [...new Set(v)];
  throw new ConnectorError('bots must be "all" or a list of bot ids.');
}

function checkValues(
  given: Record<string, string>,
  kind: "env" | "header",
  allowEmpty = false,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(given)) {
    if (kind === "env") {
      const problem = secretNameProblem(name);
      if (problem) throw new ConnectorError(problem.replace("A secret's name", "A variable's name"));
    } else if (!HEADER_NAME.test(name)) {
      throw new ConnectorError(`"${name.slice(0, 64)}" isn't a header name: letters, digits and - only.`);
    }
    if (typeof value !== "string" || value.length > MAX_VALUE || (!allowEmpty && value === "")) {
      throw new ConnectorError(`Give ${name} a value (${MAX_VALUE.toLocaleString("en-US")} characters at most).`);
    }
    out[name] = value;
  }
  return out;
}
