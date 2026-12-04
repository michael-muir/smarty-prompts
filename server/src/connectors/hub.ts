// The connected apps' MCP clients (#34): one per enabled connector, connected the first time a run needs it, with its
// status and tools; signing in; and each run's tools, bound to its bot and the user's permissions.
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { childEnv } from "../child-env.ts";
import { redact } from "../secrets.ts";
import type { DataOwner } from "../teams/owner.ts";
import type {
  Connector,
  ConnectorAccess,
  ConnectorStatus,
  PublicConnector,
  RunCallbacks,
  RunConnectorTool,
} from "../types.ts";
import { CALLBACK_PATH, ConnectorAuth, PendingSignIns } from "./oauth.ts";
import { type ConnectorStore, permissionFor } from "./store.ts";
import { argsSummary, resultText, runToolName, slugs } from "./tools.ts";

/** How long connecting may take, start to listed tools. */
const CONNECT_MS = 30_000;
/** How long one tool call may take. */
export const CALL_MS = 120_000;
/** How long a run waits for its bot's connectors before it starts without the ones that aren't ready. */
export const PREPARE_MS = 10_000;

export interface McpTool {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean };
}

interface Live {
  status: ConnectorStatus;
  error?: string;
  tools: McpTool[];
  client?: Client;
  transport?: Transport;
  connecting?: Promise<void>;
  /** Bumped by each connect and close: a connect that finds it changed was overtaken, and undoes itself. */
  generation: number;
  /** A sign-in under way: the transport whose finishAuth takes the code. */
  signIn?: { auth: ConnectorAuth; transport: StreamableHTTPClientTransport };
}

export interface HubDeps {
  store: ConnectorStore;
  /** Where sign-ins come back: the public URL on a server (#306), else "http://127.0.0.1:<port>" once listening. */
  callbackBase(): string | undefined;
  version?: string;
}

export class ConnectorHub {
  private readonly deps: HubDeps;
  private readonly live = new Map<string, Live>();
  private readonly pending = new PendingSignIns();

  constructor(deps: HubDeps) {
    this.deps = deps;
  }

  private state(id: string): Live {
    let l = this.live.get(id);
    if (!l) {
      l = { status: "off", tools: [], generation: 0 };
      this.live.set(id, l);
    }
    return l;
  }

  /** A connector for the API: its status and tools with their permissions. */
  view(c: Connector): PublicConnector {
    const l = this.state(c.id);
    const auth = c.transport.kind === "url" ? this.auth(c) : undefined;
    return {
      ...c,
      status: c.enabled ? l.status : "off",
      ...(l.error ? { error: l.error } : {}),
      tools: l.tools.map((t) => {
        const readOnly = t.annotations?.readOnlyHint === true;
        return {
          name: t.name,
          description: t.description ?? "",
          readOnly,
          permission: permissionFor(c, t.name, readOnly),
        };
      }),
      signedIn: auth?.signedIn() ?? false,
    };
  }

  /** Connects a connector if it isn't, and lists its tools. Never throws: the status says how it went. */
  ensure(c: Connector): Promise<void> {
    const l = this.state(c.id);
    if (l.status === "ready" && l.client) return Promise.resolve();
    if (l.connecting) return l.connecting;
    const connecting: Promise<void> = this.connect(c).finally(() => {
      if (l.connecting === connecting) l.connecting = undefined;
    });
    l.connecting = connecting;
    return connecting;
  }

  /**
   * The sign-in provider. Only a sign-in the user started is `interactive`: a connect in the background may refresh
   * tokens, but never starts an authorization (it would replace the PKCE verifier of a sign-in under way) or
   * registers the app.
   */
  private auth(c: Connector, interactive = false): ConnectorAuth | undefined {
    const base = this.deps.callbackBase();
    return base ? new ConnectorAuth(this.deps.store, c.id, `${base}${CALLBACK_PATH}`, interactive) : undefined;
  }

  /** The connector's secret values, for cutting out of anything that's shown, logged or given to a model. */
  private secretsOf(c: Connector): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(this.deps.store.env(c))) out[k] = v;
    for (const [k, v] of Object.entries(this.deps.store.headers(c))) out[`header ${k}`] = v;
    const tokens = this.deps.store.oauth(c.id, "tokens") as
      | { access_token?: unknown; refresh_token?: unknown }
      | undefined;
    if (typeof tokens?.access_token === "string") out["access token"] = tokens.access_token;
    if (typeof tokens?.refresh_token === "string") out["refresh token"] = tokens.refresh_token;
    return out;
  }

  /** Text about a connector with its secrets cut out. */
  private clean(c: Connector, text: string): string {
    return redact(text, this.secretsOf(c));
  }

  private async connect(c: Connector): Promise<void> {
    const l = this.state(c.id);
    // This connect's number first: a close from now on (the user turning it off) makes it give up.
    const generation = ++l.generation;
    const overtaken = () => l.generation !== generation;
    l.status = "connecting";
    l.error = undefined;
    const old = l.client;
    l.client = undefined;
    l.transport = undefined;
    await old?.close().catch((err: unknown) => console.warn(`Couldn't close the app ${c.name}:`, err));
    if (overtaken()) return;
    const client = new Client({ name: "SmartyPrompts", version: this.deps.version ?? "0" });
    try {
      const transport = await this.open(c, client);
      if (overtaken()) {
        // Closed, turned off or changed meanwhile: this connection isn't wanted.
        await client.close().catch(() => {});
        return;
      }
      l.client = client;
      l.transport = transport;
      transport.onclose = () => {
        // The server went away (it crashed, or was stopped): the next use connects again.
        if (l.client === client) {
          l.client = undefined;
          l.transport = undefined;
          if (l.status === "ready") l.status = "off";
        }
      };
      client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
        void this.listTools(c.id, client).catch((err: unknown) =>
          console.warn(`Couldn't list ${c.name}'s tools again:`, err instanceof Error ? err.message : err),
        );
      });
      await this.listTools(c.id, client);
      if (overtaken()) return;
      l.status = "ready";
    } catch (err) {
      await client.close().catch(() => {});
      if (overtaken()) return;
      l.client = undefined;
      l.transport = undefined;
      if (err instanceof UnauthorizedError || isUnauthorized(err)) {
        l.status = "needs-sign-in";
        l.error = undefined;
      } else {
        l.status = "error";
        l.error = this.clean(c, describe(err));
        console.warn(`The app ${c.name} couldn't connect:`, l.error);
      }
    }
  }

  /** Opens the connector's transport on `client`: a command, or a URL over Streamable HTTP, else SSE. */
  private async open(c: Connector, client: Client): Promise<Transport> {
    const t = c.transport;
    if (t.kind === "command") {
      const env: Record<string, string> = {};
      for (const [k, v] of Object.entries(childEnv())) if (v !== undefined) env[k] = v;
      const transport = new StdioClientTransport({
        command: t.command,
        args: t.args,
        env: { ...env, ...this.deps.store.env(c) },
        cwd: this.deps.store.workDir(c.id),
        stderr: "pipe",
      });
      // What the server says on stderr explains a failed start.
      const said: string[] = [];
      transport.stderr?.on("data", (chunk: Buffer) => {
        said.push(chunk.toString("utf8"));
        if (said.length > 20) said.shift();
      });
      try {
        await client.connect(transport, { timeout: CONNECT_MS });
      } catch (err) {
        const tail = said.join("").trim().split(/\r?\n/).slice(-3).join(" ");
        throw new Error(`${describe(err)}${tail ? ` (it said: ${tail.slice(0, 300)})` : ""}`);
      }
      return transport;
    }
    const url = new URL(t.url);
    const headers = this.deps.store.headers(c);
    // Without tokens there's nothing to refresh: no provider, so a 401 just says sign-in is needed.
    const auth = this.auth(c);
    const opts = { requestInit: { headers }, ...(auth?.signedIn() ? { authProvider: auth } : {}) };
    const http = new StreamableHTTPClientTransport(url, opts);
    try {
      await client.connect(http, { timeout: CONNECT_MS });
      return http;
    } catch (err) {
      if (err instanceof UnauthorizedError || isUnauthorized(err) || !looksLikeOldServer(err)) throw err;
    }
    // An older server: SSE.
    const sse = new SSEClientTransport(url, opts);
    await client.connect(sse, { timeout: CONNECT_MS });
    return sse;
  }

  private async listTools(id: string, client: Client): Promise<void> {
    const tools: McpTool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const r = await client.listTools(cursor ? { cursor } : undefined, { timeout: CONNECT_MS });
      tools.push(...(r.tools as McpTool[]));
      cursor = r.nextCursor;
      if (!cursor) break;
    }
    this.state(id).tools = tools;
  }

  /** Stops a connector's server or connection, and any connect under way. */
  async close(id: string): Promise<void> {
    const l = this.live.get(id);
    if (!l) return;
    l.generation++;
    l.connecting = undefined;
    const client = l.client;
    l.client = undefined;
    l.transport = undefined;
    if (l.status === "ready" || l.status === "connecting") l.status = "off";
    await client?.close().catch((err: unknown) => console.warn(`Couldn't close the app ${id}:`, err));
  }

  /** Forgets a removed connector. */
  async forget(id: string): Promise<void> {
    await this.close(id);
    this.live.delete(id);
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.live.keys()].map((id) => this.close(id)));
  }

  /** Connects again and lists the tools. */
  async refresh(c: Connector): Promise<void> {
    await this.close(c.id);
    await this.ensure(c);
  }

  /**
   * Starts signing in: the URL to open in the browser, or ready when the server let us in (tokens still good, or no
   * sign-in needed). Throws when it can't start, with a message for the user.
   */
  /** `by`: the account starting it (#306), so only that person's browser can finish it. */
  async signIn(c: Connector, by?: string): Promise<{ authorizeUrl: string } | { ready: true }> {
    if (c.transport.kind !== "url") throw new Error("Apps started by a command don't sign in.");
    const auth = this.auth(c, true);
    if (!auth) throw new Error("Signing in isn't ready yet: try again in a moment.");
    await this.close(c.id);
    const l = this.state(c.id);
    // A sign-in started earlier and not finished: its connection goes.
    await l.signIn?.transport.close().catch(() => {});
    l.signIn = undefined;
    const client = new Client({ name: "SmartyPrompts", version: this.deps.version ?? "0" });
    const transport = new StreamableHTTPClientTransport(new URL(c.transport.url), {
      requestInit: { headers: this.deps.store.headers(c) },
      authProvider: auth,
    });
    try {
      await client.connect(transport, { timeout: CONNECT_MS });
      // In already: use this connection.
      await client.close().catch(() => {});
      await this.refresh(c);
      return { ready: true };
    } catch (err) {
      if (!(err instanceof UnauthorizedError) || !auth.authorizeUrl) {
        await client.close().catch(() => {});
        l.status = "error";
        l.error = this.clean(c, describe(err));
        throw new Error(`Couldn't start signing in to ${c.name}: ${l.error}`);
      }
    }
    l.status = "needs-sign-in";
    l.error = undefined;
    l.signIn = { auth, transport };
    this.pending.add(auth.state(), c.id, by);
    return { authorizeUrl: auth.authorizeUrl.toString() };
  }

  /** The browser came back with a code: finish the sign-in and connect. Says how it went, for the browser's page. */
  async finishSignIn(
    state: string,
    code: string | undefined,
    error: string | undefined,
    lookUp: (id: string) => Connector | undefined,
    caller?: string,
  ): Promise<{ ok: boolean; message: string }> {
    const id = this.pending.take(state, caller);
    const c = id ? lookUp(id) : undefined;
    const sign = id ? this.state(id).signIn : undefined;
    if (!id || !c || !sign)
      return { ok: false, message: "This sign-in has expired. Start it again from SmartyPrompts." };
    this.state(id).signIn = undefined;
    if (error || !code) {
      const why = `the last sign-in didn't finish${error ? ` (${error.slice(0, 200)})` : ""}`;
      this.state(id).error = why;
      await sign.transport.close().catch(() => {});
      return { ok: false, message: `${c.name} didn't sign you in${error ? ` (${error.slice(0, 200)})` : ""}.` };
    }
    try {
      await sign.transport.finishAuth(code);
    } catch (err) {
      const l = this.state(id);
      l.status = "error";
      l.error = this.clean(c, describe(err));
      return { ok: false, message: `Couldn't finish signing in to ${c.name}: ${l.error}` };
    }
    await sign.transport.close().catch(() => {});
    await this.refresh(c);
    const l = this.state(id);
    return l.status === "ready"
      ? { ok: true, message: `Connected to ${c.name}. You can close this tab and go back to SmartyPrompts.` }
      : { ok: false, message: `Signed in, but ${c.name} couldn't connect: ${l.error ?? l.status}` };
  }

  /** Deletes a connector's sign-in and stops it. */
  async signOut(c: Connector): Promise<void> {
    await this.close(c.id);
    this.deps.store.dropOAuth(c.id);
    this.state(c.id).status = "off";
  }

  /**
   * Gets a bot's connectors ready for a run (at most `waitMs` in all) and gives its tools. Ones not ready by then
   * are left out, named in `missing` for the chat to say so.
   */
  async prepare(
    botId: string,
    signal: AbortSignal,
    waitMs = PREPARE_MS,
    owner?: DataOwner,
  ): Promise<{ access?: ConnectorAccess; missing: { name: string; why: string }[] }> {
    const mine = this.deps.store.forBot(botId, owner);
    if (mine.length === 0) return { missing: [] };
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all(mine.map((c) => this.ensure(c))),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, waitMs);
        signal.addEventListener("abort", () => resolve(), { once: true });
      }),
    ]);
    clearTimeout(timer);
    const missing: { name: string; why: string }[] = [];
    const ready: Connector[] = [];
    for (const c of mine) {
      const l = this.state(c.id);
      if (l.status === "ready" && l.client) ready.push(c);
      else
        missing.push({
          name: c.name,
          why:
            l.status === "needs-sign-in"
              ? "sign in from Settings › Connected apps"
              : l.status === "connecting"
                ? "it's still starting"
                : (l.error ?? "it isn't connected"),
        });
    }
    return ready.length > 0 ? { access: this.access(botId, ready), missing } : { missing };
  }

  /** The tools of these connectors (ready ones) as a run offers them, each call through the user's permission. */
  private access(botId: string, ready: Connector[]): ConnectorAccess {
    const names = slugs(this.deps.store.list());
    const byName = new Map<string, { c: Connector; tool: McpTool }>();
    const tools: RunConnectorTool[] = [];
    for (const c of ready) {
      const slug = names.get(c.id) ?? "app";
      for (const tool of this.state(c.id).tools) {
        if (permissionFor(c, tool.name, tool.annotations?.readOnlyHint === true) === "block") continue;
        const name = runToolName(slug, tool.name);
        if (byName.has(name)) continue;
        byName.set(name, { c, tool });
        tools.push({
          name,
          app: c.name,
          tool: tool.name,
          description: `${tool.description ?? tool.name} (from ${c.name})`.slice(0, 1024),
          inputSchema: tool.inputSchema ?? { type: "object", properties: {} },
        });
      }
    }
    return {
      tools,
      call: (name, args, opts) => {
        const found = byName.get(name);
        if (!found) return Promise.resolve({ ok: false, text: `There's no tool called "${name.slice(0, 80)}".` });
        return this.callTool(botId, found.c, found.tool, args, opts);
      },
    };
  }

  /** The tools a connector listed when it last connected, with their schemas; none when it isn't connected. */
  toolSpecs(id: string): readonly McpTool[] {
    return this.live.get(id)?.tools ?? [];
  }

  /**
   * Calls one of a connector's tools for a bot, through the user's permissions as they are now. A tool given by name
   * is looked up among those the connector listed.
   */
  async callTool(
    botId: string,
    c: Connector,
    which: McpTool | string,
    args: Record<string, unknown>,
    { signal, requestApproval }: { signal: AbortSignal; requestApproval: RunCallbacks["requestApproval"] },
  ): Promise<{ ok: boolean; text: string }> {
    // The app as it is now: the user may have removed it, turned it off, taken it from this bot or changed the
    // tool's permission since the run started.
    const now = this.deps.store.get(c.id);
    if (!now) return { ok: false, text: `The user removed ${c.name}.` };
    if (!now.enabled) return { ok: false, text: `The user turned ${c.name} off.` };
    if (now.bots !== "all" && !now.bots.includes(botId)) {
      return { ok: false, text: `The user took ${c.name} away from you.` };
    }
    const tool = typeof which === "string" ? this.state(c.id).tools.find((t) => t.name === which) : which;
    if (!tool) return { ok: false, text: `${c.name} has no tool called "${String(which).slice(0, 80)}".` };
    const permission = permissionFor(now, tool.name, tool.annotations?.readOnlyHint === true);
    if (permission === "block") return { ok: false, text: "The user blocked this tool." };
    if (permission === "ask") {
      const decision = await requestApproval(
        { tool: `${c.name}: ${tool.name}`, summary: argsSummary(args), input: args },
        signal,
      );
      if (!decision.allow) return { ok: false, text: `The user denied this: ${decision.reason}` };
    }
    await this.ensure(now);
    const client = this.state(c.id).client;
    if (!client)
      return { ok: false, text: `${c.name} isn't connected: ${this.state(c.id).error ?? "try again later"}.` };
    try {
      const result = await client.callTool({ name: tool.name, arguments: args }, undefined, {
        signal,
        timeout: CALL_MS,
      });
      const r = resultText(result);
      return { ok: r.ok, text: this.clean(now, r.text) };
    } catch (err) {
      if (signal.aborted) return { ok: false, text: "Stopped before the app answered." };
      if (isUnauthorized(err)) this.state(c.id).status = "needs-sign-in";
      return { ok: false, text: `${c.name} answered with an error: ${this.clean(now, describe(err))}` };
    }
  }
}

function describe(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  return text.replace(/\s+/g, " ").trim().slice(0, 500) || "an unknown error";
}

function isUnauthorized(err: unknown): boolean {
  const code = (err as { code?: unknown } | undefined)?.code;
  return code === 401 || (err instanceof Error && /\b401\b|unauthori[sz]ed/i.test(err.message));
}

/** A Streamable HTTP failure that means the server only speaks the older SSE transport. */
function looksLikeOldServer(err: unknown): boolean {
  const code = (err as { code?: unknown } | undefined)?.code;
  return code === 404 || code === 405 || (err instanceof Error && /\b(404|405)\b/.test(err.message));
}
