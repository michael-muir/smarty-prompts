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

interface McpTool {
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
  /** A sign-in under way: the transport whose finishAuth takes the code. */
  signIn?: { auth: ConnectorAuth; transport: StreamableHTTPClientTransport };
}

export interface HubDeps {
  store: ConnectorStore;
  /** Where sign-ins come back ("http://127.0.0.1:<port>"), once the webhook listener is up. */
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
      l = { status: "off", tools: [] };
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
    l.connecting = this.connect(c).finally(() => {
      l.connecting = undefined;
    });
    return l.connecting;
  }

  private auth(c: Connector): ConnectorAuth | undefined {
    const base = this.deps.callbackBase();
    return base ? new ConnectorAuth(this.deps.store, c.id, `${base}${CALLBACK_PATH}`) : undefined;
  }

  private async connect(c: Connector): Promise<void> {
    const l = this.state(c.id);
    await this.close(c.id);
    l.status = "connecting";
    l.error = undefined;
    const client = new Client({ name: "SmartyPrompts", version: this.deps.version ?? "0" });
    try {
      const transport = await this.open(c, client);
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
      l.status = "ready";
    } catch (err) {
      await client.close().catch(() => {});
      l.client = undefined;
      l.transport = undefined;
      if (err instanceof UnauthorizedError || isUnauthorized(err)) {
        l.status = "needs-sign-in";
        l.error = undefined;
      } else {
        l.status = "error";
        l.error = describe(err);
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
    const auth = this.auth(c);
    const opts = { requestInit: { headers }, ...(auth ? { authProvider: auth } : {}) };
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

  /** Stops a connector's server or connection. */
  async close(id: string): Promise<void> {
    const l = this.live.get(id);
    if (!l) return;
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
  async signIn(c: Connector): Promise<{ authorizeUrl: string } | { ready: true }> {
    if (c.transport.kind !== "url") throw new Error("Apps started by a command don't sign in.");
    const auth = this.auth(c);
    if (!auth) throw new Error("Signing in isn't ready yet: try again in a moment.");
    await this.close(c.id);
    const l = this.state(c.id);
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
        l.status = "error";
        l.error = describe(err);
        throw new Error(`Couldn't start signing in to ${c.name}: ${l.error}`);
      }
    }
    l.status = "needs-sign-in";
    l.signIn = { auth, transport };
    this.pending.add(auth.state(), c.id);
    return { authorizeUrl: auth.authorizeUrl.toString() };
  }

  /** The browser came back with a code: finish the sign-in and connect. Says how it went, for the browser's page. */
  async finishSignIn(
    state: string,
    code: string | undefined,
    error: string | undefined,
    lookUp: (id: string) => Connector | undefined,
  ): Promise<{ ok: boolean; message: string }> {
    const id = this.pending.take(state);
    const c = id ? lookUp(id) : undefined;
    const sign = id ? this.state(id).signIn : undefined;
    if (!id || !c || !sign)
      return { ok: false, message: "This sign-in has expired. Start it again from SmartyPrompts." };
    this.state(id).signIn = undefined;
    if (error || !code) {
      return { ok: false, message: `${c.name} didn't sign you in${error ? ` (${error.slice(0, 200)})` : ""}.` };
    }
    try {
      await sign.transport.finishAuth(code);
    } catch (err) {
      const l = this.state(id);
      l.status = "error";
      l.error = describe(err);
      return { ok: false, message: `Couldn't finish signing in to ${c.name}: ${l.error}` };
    }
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
  ): Promise<{ access?: ConnectorAccess; missing: { name: string; why: string }[] }> {
    const mine = this.deps.store.forBot(botId);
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
    return ready.length > 0 ? { access: this.access(ready), missing } : { missing };
  }

  /** The tools of these connectors (ready ones) as a run offers them, each call through the user's permission. */
  private access(ready: Connector[]): ConnectorAccess {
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
        return this.call(found.c, found.tool, args, opts);
      },
    };
  }

  private async call(
    c: Connector,
    tool: McpTool,
    args: Record<string, unknown>,
    { signal, requestApproval }: { signal: AbortSignal; requestApproval: RunCallbacks["requestApproval"] },
  ): Promise<{ ok: boolean; text: string }> {
    // The permission as it is now: the user may have changed it since the run started.
    const now = this.deps.store.get(c.id) ?? c;
    const permission = permissionFor(now, tool.name, tool.annotations?.readOnlyHint === true);
    if (!now.enabled) return { ok: false, text: `The user turned ${c.name} off.` };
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
      return resultText(result);
    } catch (err) {
      if (signal.aborted) return { ok: false, text: "Stopped before the app answered." };
      if (isUnauthorized(err)) this.state(c.id).status = "needs-sign-in";
      return { ok: false, text: `${c.name} answered with an error: ${describe(err)}` };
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
