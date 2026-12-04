// The composio source (#173): Composio's toolkits in the catalog, off unless a Composio key is saved. Sign-in runs
// on Composio's managed auth; tools come from the toolkit; anything not marked read-only asks every time.
import { type DataOwner, usesConnection } from "../teams/owner.ts";
import {
  type CatalogConnection,
  type CatalogConnectionStore,
  isRecord,
  type Json,
  MAX_APP_TOOLS,
  MAX_APPS,
  resultText,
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

export const COMPOSIO_API = "https://backend.composio.dev/api/v3.1";
const NO_KEY = "Add a Composio key in Settings first.";

export interface ComposioOptions {
  store: CatalogConnectionStore;
  /** Read on every use, from the secret store: the source is off while it returns nothing. */
  key: () => string | undefined;
  baseUrl?: string;
  /** Where Composio sends the browser back after sign-in, when there's a page for it. */
  callbackUrl?: () => string | undefined;
}

// ---------- parsers for Composio's responses (shared with the drift test) ----------

/** A toolkit's first category name ({id, name} objects), if it has one. */
function firstCategory(v: unknown): { category?: string } {
  const first = Array.isArray(v) ? v.find(isRecord) : undefined;
  const name = first ? str(first.name) || str(first.id) : "";
  return name ? { category: name } : {};
}

export function parseToolkits(body: unknown): { apps: CatalogApp[]; next: string | undefined } {
  const items = isRecord(body) && Array.isArray(body.items) ? body.items.filter(isRecord) : [];
  return {
    apps: items.flatMap((t) =>
      str(t.slug)
        ? [
            {
              id: str(t.slug),
              name: str(t.name) || str(t.slug),
              description: isRecord(t.meta) ? str(t.meta.description) : "",
              source: "composio" as const,
              ...firstCategory(isRecord(t.meta) ? t.meta.categories : undefined),
            },
          ]
        : [],
    ),
    next: isRecord(body) && typeof body.next_cursor === "string" && body.next_cursor ? body.next_cursor : undefined,
  };
}

export function parseTools(body: unknown): { tools: ToolSpec[]; next: string | undefined } {
  const items = isRecord(body) && Array.isArray(body.items) ? body.items.filter(isRecord) : [];
  return {
    tools: items.flatMap((t) => {
      if (!str(t.slug)) return [];
      const readOnly = Array.isArray(t.tags) && t.tags.includes("readOnlyHint");
      return [
        {
          name: str(t.slug),
          description: (str(t.description) || str(t.name)).slice(0, 1000),
          inputSchema: isRecord(t.input_parameters) ? t.input_parameters : { type: "object", properties: {} },
          readOnly,
          permission: readOnly ? ("allow" as const) : ("ask" as const),
        },
      ];
    }),
    next: isRecord(body) && typeof body.next_cursor === "string" && body.next_cursor ? body.next_cursor : undefined,
  };
}

export const parseAuthConfigId = (body: unknown): string =>
  isRecord(body) && isRecord(body.auth_config) ? str(body.auth_config.id) : "";

export function parseLink(body: unknown): { url: string; accountId: string } {
  return isRecord(body)
    ? { url: str(body.redirect_url), accountId: str(body.connected_account_id) }
    : { url: "", accountId: "" };
}

export const parseAccountStatus = (body: unknown): string => (isRecord(body) ? str(body.status) : "");

export function parseExecute(body: unknown): { ok: boolean; value: unknown } {
  if (!isRecord(body)) return { ok: false, value: "Composio's answer wasn't readable." };
  return body.successful === true
    ? { ok: true, value: body.data ?? null }
    : { ok: false, value: str(body.error) || body };
}

const errorMessage = (body: unknown): string => (isRecord(body) && isRecord(body.error) ? str(body.error.message) : "");

// ---------- the provider ----------

export class ComposioIntegrations implements IntegrationProvider {
  readonly id = "composio" as const;
  private readonly opts: ComposioOptions;
  private readonly base: string;
  /** Each connection's tools, as last listed, so a call knows whether it changes something. */
  private readonly known = new Map<string, ToolSpec[]>();

  constructor(opts: ComposioOptions) {
    this.opts = opts;
    this.base = (opts.baseUrl ?? COMPOSIO_API).replace(/\/+$/, "");
  }

  private async request(method: string, path: string, body: Json | undefined, signal: AbortSignal): Promise<unknown> {
    const key = this.opts.key();
    if (!key) throw new Error(NO_KEY);
    const res = await fetch(`${this.base}${path}`, {
      method,
      headers: {
        "x-api-key": key,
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
      throw new Error(resultText(`Composio: ${errorMessage(parsed) || `HTTP ${res.status}`}`, [key]));
    }
    return parsed;
  }

  async prepare(botId: string, signal: AbortSignal, owner?: DataOwner): Promise<RunPrepared> {
    // Off without credentials: nothing to offer and nothing to say.
    if (!this.opts.key()) return { missing: [] };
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
    if (!this.opts.key()) return [];
    const apps: CatalogApp[] = [];
    let cursor: string | undefined;
    do {
      const q = new URLSearchParams({ limit: "100" });
      if (query.text) q.set("search", query.text);
      if (cursor) q.set("cursor", cursor);
      const page = parseToolkits(await this.request("GET", `/toolkits?${q}`, undefined, signal));
      apps.push(...page.apps);
      cursor = page.next;
    } while (cursor && apps.length < MAX_APPS);
    return apps.slice(0, MAX_APPS);
  }

  async connect(app: AppRef, account: AccountLabel, signal: AbortSignal): Promise<ConnectStep> {
    if (app.provider !== "composio") throw new Error(`This is the composio source, not ${app.provider}.`);
    const authConfigId = parseAuthConfigId(
      await this.request(
        "POST",
        "/auth_configs",
        { toolkit: { slug: app.appId }, auth_config: { type: "use_composio_managed_auth" } },
        signal,
      ),
    );
    if (!authConfigId) throw new Error(`Composio didn't set up sign-in for ${app.appId}.`);
    const callback = this.opts.callbackUrl?.();
    const link = parseLink(
      await this.request(
        "POST",
        "/connected_accounts/link",
        {
          auth_config_id: authConfigId,
          user_id: this.opts.store.userId,
          ...(callback ? { callback_url: callback } : {}),
        },
        signal,
      ),
    );
    if (!link.url || !link.accountId) throw new Error(`Composio didn't return a sign-in link for ${app.appId}.`);
    const c = this.opts.store.add({
      provider: "composio",
      app: app.appId,
      name: account.trim().slice(0, 80) || app.appId,
      remoteId: link.accountId,
    });
    return { kind: "oauth", connection: { provider: "composio", id: c.id }, url: link.url };
  }

  private connection(conn: ConnectionRef): CatalogConnection {
    const c = conn.provider === "composio" ? this.opts.store.get(conn.id) : undefined;
    if (!c || c.provider !== "composio" || !c.remoteId) {
      throw new Error(`There's no composio connection "${conn.id.slice(0, 80)}".`);
    }
    return c;
  }

  private async active(c: CatalogConnection, signal: AbortSignal): Promise<string> {
    const id = c.remoteId ?? "";
    const status = parseAccountStatus(
      await this.request("GET", `/connected_accounts/${encodeURIComponent(id)}`, undefined, signal),
    );
    if (status !== "ACTIVE") throw new Error(`Finish signing in to ${c.name} first.`);
    return id;
  }

  async tools(conn: ConnectionRef, signal: AbortSignal): Promise<ToolSpec[]> {
    const c = this.connection(conn);
    await this.active(c, signal);
    const tools: ToolSpec[] = [];
    let cursor: string | undefined;
    do {
      const q = new URLSearchParams({ toolkit_slug: c.app, limit: "100" });
      if (cursor) q.set("cursor", cursor);
      const page = parseTools(await this.request("GET", `/tools?${q}`, undefined, signal));
      tools.push(...page.tools);
      cursor = page.next;
    } while (cursor && tools.length < MAX_APP_TOOLS);
    const listed = tools.slice(0, MAX_APP_TOOLS);
    this.known.set(c.id, listed);
    return listed;
  }

  async call(conn: ConnectionRef, name: string, args: Record<string, unknown>, ctx: CallContext): Promise<ToolResult> {
    const key = this.opts.key();
    if (!key) return { ok: false, text: NO_KEY };
    const clean = (v: unknown) => resultText(v, [key]);
    try {
      const c = this.connection(conn);
      if (c.bots && !c.bots.includes(ctx.botId)) return { ok: false, text: `This bot can't use ${c.name}.` };
      const tool = (this.known.get(c.id) ?? (await this.tools(conn, ctx.signal))).find((t) => t.name === name);
      if (!tool) return { ok: false, text: `${c.name} has no tool named ${name.slice(0, 80)}.` };
      if (!tool.readOnly) {
        const decision = await ctx.requestApproval(
          {
            tool: `${c.name}: ${tool.name}`,
            summary: `Composio: ${tool.name} on ${c.name}`,
            input: JSON.parse(clean(args)) as Record<string, unknown>,
          },
          ctx.signal,
        );
        if (!decision.allow) return { ok: false, text: `The user denied this: ${decision.reason}` };
      }
      const accountId = await this.active(c, ctx.signal);
      const r = parseExecute(
        await this.request(
          "POST",
          `/tools/execute/${encodeURIComponent(tool.name)}`,
          { connected_account_id: accountId, user_id: this.opts.store.userId, arguments: args },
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
