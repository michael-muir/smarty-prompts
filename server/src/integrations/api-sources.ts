// API sources (#172): OpenAPI documents and GraphQL endpoints as connected apps. The store, and the provider that
// both kinds share: credentials in the secret store, reads that run, changes that always ask.

import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { redact, type SecretStore } from "../secrets.ts";
import { type DataOwner, usesConnection } from "../teams/owner.ts";
import { accessFrom } from "./runs.ts";
import type {
  AccountLabel,
  AppRef,
  CallContext,
  ConnectionRef,
  ConnectStep,
  IntegrationProvider,
  RunPrepared,
  ToolResult,
  ToolSpec,
} from "./types.ts";

export type ApiKind = "openapi" | "graphql";

export interface ApiAuth {
  scheme: "none" | "bearer" | "header" | "query";
  /** The header or query parameter that carries the key ("header" and "query" schemes). */
  name?: string;
}

/** How to call one tool: an OpenAPI operation, or a GraphQL document of one kind. */
export type ApiCall =
  | {
      kind: "openapi";
      method: string;
      path: string;
      params: { name: string; in: "path" | "query" | "header" }[];
      body: boolean;
    }
  | { kind: "graphql"; operation: "query" | "mutation" };

export interface ApiTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnly: boolean;
  call: ApiCall;
}

export interface ApiSource {
  id: string;
  kind: ApiKind;
  name: string;
  /** The OpenAPI document's URL, or the GraphQL endpoint. */
  url: string;
  /** Where OpenAPI calls go (from the document's servers, resolved at connect, or as given). */
  baseUrl?: string;
  auth: ApiAuth;
  /** The bots allowed to use it; every bot when absent. */
  bots?: string[];
  /** Shared with the team (#309): members' runs may use it. Only the team owner's runs when absent. */
  shared?: boolean;
  tools: ApiTool[];
}

export const MAX_DOCUMENT_BYTES = 5_000_000;
export const MAX_TOOLS = 200;
export const MAX_RESULT = 30_000;

const SECRET_PREFIX = "api-source:";

/** The sources in <dataDir>/api-sources.json; each key lives in the secret store, never in the file. */
export class ApiSourceStore {
  private readonly file: string;
  private readonly secrets: SecretStore;
  private sources: ApiSource[];

  constructor(dataDir: string, secrets: SecretStore) {
    this.file = join(dataDir, "api-sources.json");
    this.secrets = secrets;
    this.sources = existsSync(this.file) ? (JSON.parse(readFileSync(this.file, "utf8")) as ApiSource[]) : [];
  }

  list(): ApiSource[] {
    return [...this.sources];
  }

  get(id: string): ApiSource | undefined {
    return this.sources.find((s) => s.id === id);
  }

  add(source: Omit<ApiSource, "id">, secret: string | undefined): ApiSource {
    const saved: ApiSource = { ...source, id: randomUUID() };
    if (secret) this.secrets.set(SECRET_PREFIX + saved.id, secret);
    this.sources = [...this.sources, saved];
    try {
      this.save();
    } catch (err) {
      this.sources = this.sources.filter((s) => s.id !== saved.id);
      this.secrets.delete(SECRET_PREFIX + saved.id);
      throw err;
    }
    return saved;
  }

  /** Sets the bots allowed to use a source; undefined lets every bot (FR-IN-5). */
  setBots(id: string, bots: string[] | undefined): ApiSource {
    const current = this.get(id);
    if (!current) throw new Error("There's no such API source.");
    const { bots: _old, ...rest } = current;
    const next: ApiSource = bots ? { ...rest, bots } : rest;
    this.sources = this.sources.map((s) => (s.id === id ? next : s));
    this.save();
    return next;
  }

  /** Shares a source with the team, or stops sharing it (#309). */
  setShared(id: string, shared: boolean): ApiSource {
    const current = this.get(id);
    if (!current) throw new Error("There's no such API source.");
    const { shared: _old, ...rest } = current;
    const next: ApiSource = shared ? { ...rest, shared } : rest;
    this.sources = this.sources.map((s) => (s.id === id ? next : s));
    this.save();
    return next;
  }

  remove(id: string): void {
    this.sources = this.sources.filter((s) => s.id !== id);
    this.save();
    this.secrets.delete(SECRET_PREFIX + id);
  }

  secret(id: string): string | undefined {
    return this.secrets.get(SECRET_PREFIX + id);
  }

  private save(): void {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.sources, null, 2));
    renameSync(tmp, this.file);
  }
}

/** Reads a response body, at most `max` bytes, as text. */
export async function readCapped(res: Response, max: number): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw new Error(`The response is larger than ${max} bytes.`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export const cut = (text: string) => (text.length > MAX_RESULT ? `${text.slice(0, MAX_RESULT)}\n… (cut)` : text);

/** A tool name the models accept, unique among `taken`. */
export function toolName(raw: string, taken: Set<string>): string {
  const base =
    raw
      .replace(/[^A-Za-z0-9_-]+/g, "_")
      .replace(/_+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 60) || "operation";
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base.slice(0, 56)}_${n}`;
  taken.add(name);
  return name;
}

/** Applies a source's auth to a request. */
export function withAuth(url: URL, headers: Headers, auth: ApiAuth, secret: string | undefined): void {
  if (!secret || auth.scheme === "none") return;
  if (auth.scheme === "bearer") headers.set("authorization", `Bearer ${secret}`);
  else if (auth.scheme === "header") headers.set(auth.name || "x-api-key", secret);
  else url.searchParams.set(auth.name || "api_key", secret);
}

/** What each kind does: read a source's tools at connect, and call one. */
export interface ApiDriver {
  discover(
    app: { url: string; baseUrl?: string; auth: ApiAuth },
    secret: string | undefined,
    signal: AbortSignal,
  ): Promise<{ tools: ApiTool[]; baseUrl?: string }>;
  invoke(
    source: ApiSource,
    tool: ApiTool,
    args: Record<string, unknown>,
    secret: string | undefined,
    signal: AbortSignal,
  ): Promise<ToolResult>;
  /** The line on the approval card for a change. */
  describe(tool: ApiTool, source: ApiSource): string;
}

export class ApiSourceIntegrations implements IntegrationProvider {
  readonly id: ApiKind;
  private readonly store: ApiSourceStore;
  private readonly driver: ApiDriver;

  constructor(id: ApiKind, deps: { store: ApiSourceStore; driver: ApiDriver }) {
    this.id = id;
    this.store = deps.store;
    this.driver = deps.driver;
  }

  async connect(app: AppRef, account: AccountLabel, signal: AbortSignal): Promise<ConnectStep> {
    if (app.provider !== this.id) throw new Error(`This is the ${this.id} source, not ${app.provider}.`);
    if (!/^https?:\/\//.test(app.url)) throw new Error("The address must start with http:// or https://.");
    const auth = app.auth ?? { scheme: app.secret ? "bearer" : "none" };
    const found = await this.driver.discover(
      { url: app.url, ...("baseUrl" in app && app.baseUrl ? { baseUrl: app.baseUrl } : {}), auth },
      app.secret,
      signal,
    );
    const source = this.store.add(
      {
        kind: this.id,
        name: account.trim().slice(0, 80) || app.url,
        url: app.url,
        ...(found.baseUrl ? { baseUrl: found.baseUrl } : {}),
        auth,
        tools: found.tools.slice(0, MAX_TOOLS),
      },
      app.secret,
    );
    return { kind: "done", connection: { provider: this.id, id: source.id } };
  }

  private source(conn: ConnectionRef): ApiSource {
    const s = conn.provider === this.id ? this.store.get(conn.id) : undefined;
    if (!s || s.kind !== this.id) throw new Error(`There's no ${this.id} connection "${conn.id.slice(0, 80)}".`);
    return s;
  }

  async prepare(botId: string, signal: AbortSignal, owner?: DataOwner): Promise<RunPrepared> {
    signal.throwIfAborted();
    const mine = this.store
      .list()
      .filter((s) => s.kind === this.id && (!s.bots || s.bots.includes(botId)) && usesConnection(owner, s.shared));
    const apps = await Promise.all(
      mine.map(async (s) => {
        const conn = { provider: this.id, id: s.id };
        return {
          id: s.id,
          name: s.name,
          tools: await this.tools(conn, signal),
          call: (tool: string, args: Record<string, unknown>, opts: Omit<CallContext, "botId">) =>
            this.call(conn, tool, args, { ...opts, botId }),
        };
      }),
    );
    const access = accessFrom(apps);
    return access ? { access, missing: [] } : { missing: [] };
  }

  async tools(conn: ConnectionRef, signal: AbortSignal): Promise<ToolSpec[]> {
    signal.throwIfAborted();
    return this.source(conn).tools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
      readOnly: t.readOnly,
      permission: t.readOnly ? "allow" : "ask",
    }));
  }

  async call(conn: ConnectionRef, name: string, args: Record<string, unknown>, ctx: CallContext): Promise<ToolResult> {
    const source = this.source(conn);
    const secret = this.store.secret(source.id);
    const clean = (text: string) => redact(text, secret ? { API_KEY: secret } : {});
    if (source.bots && !source.bots.includes(ctx.botId)) {
      return { ok: false, text: `This bot can't use ${source.name}.` };
    }
    const tool = source.tools.find((t) => t.name === name);
    if (!tool) return { ok: false, text: `${source.name} has no tool named ${name.slice(0, 80)}.` };
    // Anything that changes something always asks (#172), whatever else is set.
    if (!tool.readOnly) {
      const decision = await ctx.requestApproval(
        {
          tool: `${source.name}: ${tool.name}`,
          summary: clean(this.driver.describe(tool, source)),
          input: JSON.parse(clean(JSON.stringify(args))) as Record<string, unknown>,
        },
        ctx.signal,
      );
      if (!decision.allow) return { ok: false, text: `The user denied this: ${decision.reason}` };
    }
    try {
      const r = await this.driver.invoke(source, tool, args, secret, ctx.signal);
      return { ok: r.ok, text: cut(clean(r.text)) };
    } catch (err) {
      if (ctx.signal.aborted) return { ok: false, text: "Stopped." };
      return { ok: false, text: clean(`${source.name}: ${err instanceof Error ? err.message : String(err)}`) };
    }
  }
}
