// The pipedream source (#173): Pipedream Connect's apps in the catalog, off unless Pipedream credentials are saved.
// Sign-in runs on a Connect link; actions become tools; anything not marked read-only asks every time.
import { type DataOwner, usesConnection } from "../teams/owner.ts";
import {
  type CatalogConnection,
  type CatalogConnectionStore,
  isRecord,
  type Json,
  MAX_APP_TOOLS,
  MAX_APPS,
  resultText,
  safeToolName,
  str,
} from "./catalog-store.ts";
import { accessFrom, type RunApp } from "./runs.ts";
import type {
  AccountLabel,
  AppRef,
  CallContext,
  CatalogApp,
  CatalogQuery,
  ConnectionRef,
  ConnectStep,
  IntegrationProvider,
  RunPrepared,
  ToolResult,
  ToolSpec,
} from "./types.ts";

export const PIPEDREAM_API = "https://api.pipedream.com/v1";
const NO_KEY = "Add Pipedream credentials in Settings first.";

export interface PipedreamCredentials {
  clientId: string;
  clientSecret: string;
  projectId: string;
  environment: "development" | "production";
}

/** Reads the saved credentials (one JSON value in the secret store), or undefined when they aren't usable. */
export function parsePipedreamCredentials(raw: string | undefined): PipedreamCredentials | undefined {
  if (!raw) return undefined;
  try {
    const v: unknown = JSON.parse(raw);
    if (!isRecord(v)) return undefined;
    const environment: PipedreamCredentials["environment"] =
      v.environment === "production" ? "production" : "development";
    const c = {
      clientId: str(v.clientId),
      clientSecret: str(v.clientSecret),
      projectId: str(v.projectId),
      environment,
    };
    return c.clientId && c.clientSecret && /^proj_[A-Za-z0-9]+$/.test(c.projectId) ? c : undefined;
  } catch {
    return undefined;
  }
}

export interface PipedreamOptions {
  store: CatalogConnectionStore;
  /** Read on every use: the source is off while it returns nothing usable. */
  credentials: () => string | undefined;
  baseUrl?: string;
}

// ---------- parsers for Pipedream's responses (shared with the drift test) ----------

export function parseApps(body: unknown): { apps: CatalogApp[]; next: string | undefined } {
  const items = isRecord(body) && Array.isArray(body.data) ? body.data.filter(isRecord) : [];
  const info = isRecord(body) && isRecord(body.page_info) ? body.page_info : {};
  return {
    apps: items.flatMap((a) =>
      str(a.name_slug)
        ? [
            {
              id: str(a.name_slug),
              name: str(a.name) || str(a.name_slug),
              description: str(a.description),
              source: "pipedream" as const,
              ...(Array.isArray(a.categories) && typeof a.categories[0] === "string" && a.categories[0]
                ? { category: a.categories[0] }
                : {}),
            },
          ]
        : [],
    ),
    next: items.length && typeof info.end_cursor === "string" && info.end_cursor ? info.end_cursor : undefined,
  };
}

/** One action as a tool, and how to call it: its key and the prop that takes the account. */
export interface PipedreamAction {
  spec: ToolSpec;
  key: string;
  appProp?: string;
}

const PROP_TYPES: Record<string, Json> = {
  string: { type: "string" },
  boolean: { type: "boolean" },
  integer: { type: "integer" },
  "string[]": { type: "array", items: { type: "string" } },
};

export function parseActions(body: unknown): { actions: PipedreamAction[]; next: string | undefined } {
  const items = isRecord(body) && Array.isArray(body.data) ? body.data.filter(isRecord) : [];
  const info = isRecord(body) && isRecord(body.page_info) ? body.page_info : {};
  const actions = items.flatMap((a): PipedreamAction[] => {
    const key = str(a.key);
    if (!key) return [];
    const props = Array.isArray(a.configurable_props) ? a.configurable_props.filter(isRecord) : [];
    const properties: Json = {};
    const required: string[] = [];
    let appProp: string | undefined;
    for (const p of props) {
      const name = str(p.name);
      if (!name) continue;
      // The account goes in the app prop, filled by the gateway, never by the model.
      if (p.type === "app") {
        appProp = name;
        continue;
      }
      const label = [str(p.label), str(p.description)].filter(Boolean).join(": ");
      properties[name] = {
        ...(PROP_TYPES[str(p.type)] ?? { type: "object" }),
        ...(label ? { description: label } : {}),
      };
      if (p.optional !== true) required.push(name);
    }
    const readOnly = isRecord(a.annotations) && a.annotations.readOnlyHint === true;
    return [
      {
        key,
        ...(appProp ? { appProp } : {}),
        spec: {
          name: safeToolName(key),
          description: (str(a.description) || str(a.name)).slice(0, 1000),
          inputSchema: { type: "object", properties, ...(required.length ? { required } : {}) },
          readOnly,
          permission: readOnly ? "allow" : "ask",
        },
      },
    ];
  });
  return {
    actions,
    next: items.length && typeof info.end_cursor === "string" && info.end_cursor ? info.end_cursor : undefined,
  };
}

export const parseConnectLink = (body: unknown): string => (isRecord(body) ? str(body.connect_link_url) : "");

/** The first working account in a user's accounts list (a bare array). */
export function parseAccount(body: unknown): string | undefined {
  const list = Array.isArray(body) ? body.filter(isRecord) : [];
  const ok = list.find((a) => a.healthy !== false && a.dead !== true && /^apn_/.test(str(a.id)));
  return ok ? str(ok.id) : undefined;
}

export function parseRun(body: unknown): { ok: boolean; value: unknown } {
  if (!isRecord(body)) return { ok: false, value: "Pipedream's answer wasn't readable." };
  const logs = Array.isArray(body.os) ? body.os.filter(isRecord) : [];
  const failed = logs.find((o) => o.err !== undefined && o.err !== null);
  if (failed) return { ok: false, value: failed.err };
  return { ok: true, value: { ret: body.ret ?? null, exports: body.exports ?? {} } };
}

const errorMessage = (body: unknown): string =>
  isRecord(body) ? str(body.error) || (isRecord(body.error) ? str(body.error.message) : "") : "";

// ---------- the provider ----------

export class PipedreamIntegrations implements IntegrationProvider {
  readonly id = "pipedream" as const;
  private readonly opts: PipedreamOptions;
  private readonly base: string;
  private token?: { value: string; until: number; for: string };
  private readonly known = new Map<string, PipedreamAction[]>();

  constructor(opts: PipedreamOptions) {
    this.opts = opts;
    this.base = (opts.baseUrl ?? PIPEDREAM_API).replace(/\/+$/, "");
  }

  private creds(): PipedreamCredentials {
    const c = parsePipedreamCredentials(this.opts.credentials());
    if (!c) throw new Error(NO_KEY);
    return c;
  }

  private secrets(): string[] {
    const c = parsePipedreamCredentials(this.opts.credentials());
    return [c?.clientSecret, this.token?.value].filter((s): s is string => Boolean(s));
  }

  private async bearer(c: PipedreamCredentials, signal: AbortSignal): Promise<string> {
    if (this.token && this.token.for === c.clientId && this.token.until > Date.now()) return this.token.value;
    const res = await fetch(`${this.base}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ grant_type: "client_credentials", client_id: c.clientId, client_secret: c.clientSecret }),
      signal,
    });
    const body: unknown = await res.json().catch(() => null);
    const value = isRecord(body) ? str(body.access_token) : "";
    if (!res.ok || !value) throw new Error(`Pipedream didn't accept the credentials (HTTP ${res.status}).`);
    const seconds = isRecord(body) && typeof body.expires_in === "number" ? body.expires_in : 3600;
    // Renewed a minute early, so a call never starts with a token about to lapse.
    this.token = { value, until: Date.now() + Math.max(0, seconds - 60) * 1000, for: c.clientId };
    return value;
  }

  private async request(method: string, path: string, body: Json | undefined, signal: AbortSignal): Promise<unknown> {
    const c = this.creds();
    const token = await this.bearer(c, signal);
    const res = await fetch(`${this.base}${path.replace("{project}", encodeURIComponent(c.projectId))}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        "x-pd-environment": c.environment,
        accept: "application/json",
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal,
    });
    const text = await res.text();
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = text;
    }
    if (!res.ok) {
      throw new Error(resultText(`Pipedream: ${errorMessage(parsed) || `HTTP ${res.status}`}`, this.secrets()));
    }
    return parsed;
  }

  async prepare(botId: string, signal: AbortSignal, owner?: DataOwner): Promise<RunPrepared> {
    // Off without credentials: nothing to offer and nothing to say.
    if (!parsePipedreamCredentials(this.opts.credentials())) return { missing: [] };
    const mine = this.opts.store
      .list()
      .filter((c) => c.provider === this.id && (!c.bots || c.bots.includes(botId)) && usesConnection(owner, c.shared));
    const missing: RunPrepared["missing"] = [];
    const apps: RunApp[] = [];
    await Promise.all(
      mine.map(async (c) => {
        const conn = { provider: this.id, id: c.id };
        try {
          apps.push({
            id: c.id,
            name: c.name,
            tools: await this.tools(conn, signal),
            call: (tool, args, opts) => this.call(conn, tool, args, { ...opts, botId }),
          });
        } catch (err) {
          missing.push({ name: c.name, why: err instanceof Error ? err.message : "it isn't connected" });
        }
      }),
    );
    // Same order every run, whichever answered first.
    apps.sort((a, b) => mine.findIndex((c) => c.id === a.id) - mine.findIndex((c) => c.id === b.id));
    const access = accessFrom(apps);
    return access ? { access, missing } : { missing };
  }

  async catalog(query: CatalogQuery, signal: AbortSignal): Promise<CatalogApp[]> {
    if (!parsePipedreamCredentials(this.opts.credentials())) return [];
    const apps: CatalogApp[] = [];
    let after: string | undefined;
    do {
      const q = new URLSearchParams({ limit: "100" });
      if (query.text) q.set("q", query.text);
      if (after) q.set("after", after);
      const page = parseApps(await this.request("GET", `/connect/apps?${q}`, undefined, signal));
      apps.push(...page.apps);
      after = page.next;
    } while (after && apps.length < MAX_APPS);
    return apps.slice(0, MAX_APPS);
  }

  async connect(app: AppRef, account: AccountLabel, signal: AbortSignal): Promise<ConnectStep> {
    if (app.provider !== "pipedream") throw new Error(`This is the pipedream source, not ${app.provider}.`);
    const url = parseConnectLink(
      await this.request(
        "POST",
        "/connect/{project}/tokens",
        { external_user_id: this.opts.store.userId, app_id: app.appId },
        signal,
      ),
    );
    if (!url) throw new Error(`Pipedream didn't return a sign-in link for ${app.appId}.`);
    const c = this.opts.store.add({
      provider: "pipedream",
      app: app.appId,
      name: account.trim().slice(0, 80) || app.appId,
    });
    return { kind: "oauth", connection: { provider: "pipedream", id: c.id }, url };
  }

  private connection(conn: ConnectionRef): CatalogConnection {
    const c = conn.provider === "pipedream" ? this.opts.store.get(conn.id) : undefined;
    if (!c || c.provider !== "pipedream") throw new Error(`There's no pipedream connection "${conn.id.slice(0, 80)}".`);
    return c;
  }

  /** The account behind a connection: found once sign-in has made it, then kept. */
  private async account(c: CatalogConnection, signal: AbortSignal): Promise<string> {
    if (c.remoteId) return c.remoteId;
    const q = new URLSearchParams({ app: c.app });
    const user = encodeURIComponent(this.opts.store.userId);
    const id = parseAccount(
      await this.request("GET", `/connect/{project}/users/${user}/accounts?${q}`, undefined, signal),
    );
    if (!id) throw new Error(`Finish signing in to ${c.name} first.`);
    this.opts.store.update(c.id, { remoteId: id });
    return id;
  }

  private async actions(c: CatalogConnection, signal: AbortSignal): Promise<PipedreamAction[]> {
    await this.account(c, signal);
    const actions: PipedreamAction[] = [];
    let after: string | undefined;
    do {
      const q = new URLSearchParams({ app: c.app, limit: "100" });
      if (after) q.set("after", after);
      const page = parseActions(await this.request("GET", `/connect/{project}/actions?${q}`, undefined, signal));
      actions.push(...page.actions);
      after = page.next;
    } while (after && actions.length < MAX_APP_TOOLS);
    const listed = actions.slice(0, MAX_APP_TOOLS);
    this.known.set(c.id, listed);
    return listed;
  }

  async tools(conn: ConnectionRef, signal: AbortSignal): Promise<ToolSpec[]> {
    return (await this.actions(this.connection(conn), signal)).map((a) => a.spec);
  }

  async call(conn: ConnectionRef, name: string, args: Record<string, unknown>, ctx: CallContext): Promise<ToolResult> {
    if (!parsePipedreamCredentials(this.opts.credentials())) return { ok: false, text: NO_KEY };
    const clean = (v: unknown) => resultText(v, this.secrets());
    try {
      const c = this.connection(conn);
      if (c.bots && !c.bots.includes(ctx.botId)) return { ok: false, text: `This bot can't use ${c.name}.` };
      const action = (this.known.get(c.id) ?? (await this.actions(c, ctx.signal))).find((a) => a.spec.name === name);
      if (!action) return { ok: false, text: `${c.name} has no tool named ${name.slice(0, 80)}.` };
      if (!action.spec.readOnly) {
        const decision = await ctx.requestApproval(
          {
            tool: `${c.name}: ${action.spec.name}`,
            summary: `Pipedream: ${action.key} on ${c.name}`,
            input: JSON.parse(clean(args)) as Record<string, unknown>,
          },
          ctx.signal,
        );
        if (!decision.allow) return { ok: false, text: `The user denied this: ${decision.reason}` };
      }
      const accountId = await this.account(c, ctx.signal);
      // The model can't choose the account: the app prop is always this connection's.
      const props: Json = { ...args };
      if (action.appProp) props[action.appProp] = { authProvisionId: accountId };
      const r = parseRun(
        await this.request(
          "POST",
          "/connect/{project}/actions/run",
          { id: action.key, external_user_id: this.opts.store.userId, configured_props: props },
          ctx.signal,
        ),
      );
      return { ok: r.ok, text: clean(r.value) };
    } catch (err) {
      if (ctx.signal.aborted) return { ok: false, text: "Stopped." };
      return { ok: false, text: clean(err instanceof Error ? err.message : String(err)) };
    }
  }
}
