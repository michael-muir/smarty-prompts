// The connected apps of #34 behind IntegrationProvider (#171): `builtin` (the catalog of hosted MCP servers that sign
// in by themselves) and `mcp` (custom servers by command or URL). A thin layer over ConnectorStore and ConnectorHub.
import type { ConnectorHub } from "../connectors/hub.ts";
import { type ConnectorStore, permissionFor } from "../connectors/store.ts";
import { CATALOG } from "../connectors/tools.ts";
import type { DataOwner } from "../teams/owner.ts";
import type { CatalogEntry, Connector } from "../types.ts";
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

interface Deps {
  store: ConnectorStore;
  hub: ConnectorHub;
  /** The catalog (tests point it at a local server). */
  catalog?: readonly CatalogEntry[];
}

export class ConnectorIntegrations implements IntegrationProvider {
  readonly id: "builtin" | "mcp";
  private readonly store: ConnectorStore;
  private readonly hub: ConnectorHub;
  private readonly entries: readonly CatalogEntry[];
  readonly catalog?: (query: CatalogQuery, signal: AbortSignal) => Promise<CatalogApp[]>;
  /** The hub prepares builtin and MCP connectors together, so only builtin offers it: nothing appears twice. */
  readonly prepare?: (botId: string, signal: AbortSignal, owner?: DataOwner) => Promise<RunPrepared>;

  constructor(id: "builtin" | "mcp", deps: Deps) {
    this.id = id;
    this.store = deps.store;
    this.hub = deps.hub;
    this.entries = deps.catalog ?? CATALOG;
    if (id === "builtin") {
      this.catalog = async (query, signal) => this.list(query, signal);
      this.prepare = (botId, signal, owner) => this.hub.prepare(botId, signal, undefined, owner);
    }
  }

  private list(query: CatalogQuery, signal: AbortSignal): CatalogApp[] {
    signal.throwIfAborted();
    const words = (query.text ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    return this.entries
      .filter((e) => words.every((w) => `${e.name} ${e.description}`.toLowerCase().includes(w)))
      .map((e) => ({
        id: e.id,
        name: e.name,
        description: e.description,
        source: this.id,
        ...(e.category ? { category: e.category } : {}),
      }));
  }

  async connect(app: AppRef, account: AccountLabel, signal: AbortSignal): Promise<ConnectStep> {
    signal.throwIfAborted();
    if (app.provider !== this.id) throw new Error(`This is the ${this.id} source, not ${app.provider}.`);
    let c: Connector;
    if (app.provider === "builtin") {
      const entry = this.entries.find((e) => e.id === app.appId);
      if (!entry) throw new Error(`There's no app "${app.appId.slice(0, 80)}" in the catalog.`);
      c = this.store.create({ name: account, catalogId: entry.id, transport: { kind: "url", url: entry.url } });
    } else {
      c = this.store.create({
        name: account,
        transport: app.transport,
        ...(app.env ? { env: app.env } : {}),
        ...(app.headers ? { headers: app.headers } : {}),
      });
    }
    const connection: ConnectionRef = { provider: this.id, id: c.id };
    try {
      if (c.transport.kind === "url") {
        const started = await untilAborted(this.hub.signIn(c), signal);
        return "authorizeUrl" in started
          ? { kind: "oauth", connection, url: started.authorizeUrl }
          : { kind: "done", connection };
      }
      await untilAborted(this.hub.ensure(c), signal);
      const view = this.hub.view(c);
      if (view.status !== "ready") throw new Error(`${c.name} couldn't connect: ${view.error ?? view.status}`);
      return { kind: "done", connection };
    } catch (err) {
      // A connection that never worked isn't kept: the user starts again.
      await this.hub.forget(c.id);
      this.store.remove(c.id);
      throw err;
    }
  }

  private connector(conn: ConnectionRef): Connector {
    const c = conn.provider === this.id ? this.store.get(conn.id) : undefined;
    // A catalog app's connection belongs to builtin; any other to mcp.
    if (!c || (c.catalogId !== undefined) !== (this.id === "builtin")) {
      throw new Error(`There's no ${this.id} connection "${conn.id.slice(0, 80)}".`);
    }
    return c;
  }

  async tools(conn: ConnectionRef, signal: AbortSignal): Promise<ToolSpec[]> {
    const c = this.connector(conn);
    await untilAborted(this.hub.ensure(c), signal);
    return this.hub.toolSpecs(c.id).map((t) => {
      const readOnly = t.annotations?.readOnlyHint === true;
      return {
        name: t.name,
        description: t.description ?? "",
        inputSchema: t.inputSchema ?? { type: "object", properties: {} },
        readOnly,
        permission: permissionFor(c, t.name, readOnly),
      };
    });
  }

  async call(conn: ConnectionRef, tool: string, args: Record<string, unknown>, ctx: CallContext): Promise<ToolResult> {
    const c = this.connector(conn);
    await untilAborted(this.hub.ensure(c), ctx.signal);
    return this.hub.callTool(ctx.botId, c, tool, args, ctx);
  }
}

/** `work`, or a rejection as soon as `signal` fires (the work itself carries on, shared). */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error("Stopped."));
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new Error("Stopped."));
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (err: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}
