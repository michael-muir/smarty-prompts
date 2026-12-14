// Google and Microsoft as integration sources (#289, #290), with the person's own OAuth app: connect starts a PKCE
// sign-in, the browser comes back to the gateway's callback, tokens go to the secret store and are refreshed as
// needed. Reads run; sending and creating always ask. `accessToken` is the sign-in other code reuses (mailboxes, #280).

import { randomBytes } from "node:crypto";
import { redact } from "../../secrets.ts";
import { type DataOwner, usesConnection } from "../../teams/owner.ts";
import { cut, readCapped } from "../api-sources.ts";
import { accessFrom } from "../runs.ts";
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
} from "../types.ts";
import {
  authorizeUrl,
  EXPIRY_MARGIN_MS,
  exchangeCode,
  type OAuthClient,
  type OAuthEndpoints,
  pkcePair,
  pollDeviceCode,
  refreshTokens,
  type SavedTokens,
  startDeviceCode,
} from "./oauth.ts";
import {
  OWN_APP_GROUPS,
  type OwnAppConnection,
  type OwnAppGroup,
  type OwnAppService,
  type OwnAppStore,
} from "./store.ts";

/** How long a sign-in waits for the browser. */
export const OWN_APP_SIGN_IN_MS = 10 * 60_000;
/** The most of a response body a tool reads. */
const MAX_BODY = 2_000_000;

/** Calls to the service's API with the connection's token. Paths are relative to the service's API base. */
export interface OwnAppApi {
  json(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<unknown>;
  text(path: string, signal?: AbortSignal): Promise<string>;
}

export interface OwnAppTool {
  name: string;
  group: OwnAppGroup;
  description: string;
  inputSchema: Record<string, unknown>;
  /** False for send and create: always asks. */
  readOnly: boolean;
  /** The approval card's line for a change. */
  describe?(args: Record<string, unknown>): string;
  run(api: OwnAppApi, args: Record<string, unknown>, signal: AbortSignal): Promise<unknown>;
}

export interface OwnAppServiceDef {
  id: OwnAppService;
  /** "Google". */
  name: string;
  catalog: { name: string; description: string };
  /** Asked for with every group: who signed in. */
  baseScopes: readonly string[];
  scopes: Record<OwnAppGroup, readonly string[]>;
  extraAuthorizeParams?: Record<string, string>;
  /** Whether the person's app needs its client secret at the token endpoint. */
  secretAllowed: boolean;
  tools: readonly OwnAppTool[];
  /** The signed-in address, from the API. */
  whoAmI(api: OwnAppApi, signal: AbortSignal): Promise<string | undefined>;
}

export interface OwnAppUrls {
  oauth: OAuthEndpoints;
  /** Where API paths go, like https://www.googleapis.com. */
  api: string;
  /** The device authorization endpoint (#306), where the service offers a device code for our scopes. */
  device?: string;
}

interface Pending {
  connectionId: string;
  verifier: string;
  redirect: string;
  until: number;
  /** The account that started it (#306); none for the local app. */
  by?: string;
}

/** A device-code sign-in under way or just over (#306). */
export type DeviceSignInStatus = { status: "none" | "waiting" | "done" | "failed"; message?: string };

interface DeviceRun {
  controller: AbortController;
  status: DeviceSignInStatus;
}

export interface OwnAppDeps {
  store: OwnAppStore;
  urls: OwnAppUrls;
  /**
   * The gateway's callback: <GATEWAY_PUBLIC_URL>/oauth/callback on a server (#306), else like
   * http://127.0.0.1:<port>/oauth/callback; undefined until it listens.
   */
  redirect(): string | undefined;
  now?: () => number;
}

export class OwnAppIntegrations implements IntegrationProvider {
  readonly id: OwnAppService;
  private readonly def: OwnAppServiceDef;
  private readonly d: OwnAppDeps;
  private readonly pending = new Map<string, Pending>();
  /** One refresh at a time per connection. */
  private readonly refreshing = new Map<string, Promise<SavedTokens>>();
  private readonly devices = new Map<string, DeviceRun>();
  private readonly now: () => number;

  constructor(def: OwnAppServiceDef, deps: OwnAppDeps) {
    this.id = def.id;
    this.def = def;
    this.d = deps;
    this.now = deps.now ?? Date.now;
  }

  async catalog(query: CatalogQuery, signal: AbortSignal): Promise<CatalogApp[]> {
    signal.throwIfAborted();
    const words = (query.text ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    const { name, description } = this.def.catalog;
    const hay = `${name} ${description}`.toLowerCase();
    return words.every((w) => hay.includes(w))
      ? [{ id: this.id, name, description, source: this.id, category: "Productivity" }]
      : [];
  }

  async connect(app: AppRef, account: AccountLabel, signal: AbortSignal, by?: string): Promise<ConnectStep> {
    signal.throwIfAborted();
    if (app.provider !== this.id) throw new Error(`This is the ${this.id} source, not ${app.provider}.`);
    const redirect = this.d.redirect();
    if (!redirect) throw new Error("The gateway isn't ready for sign-ins yet. Try again in a moment.");
    const clientId = app.clientId.trim();
    if (!clientId) throw new Error(`Paste your ${this.def.name} app's client ID.`);
    const groups = OWN_APP_GROUPS.filter((g) => app.groups.includes(g));
    if (!groups.length) throw new Error("Choose at least one of mail, calendar and files.");
    const secret = this.def.secretAllowed ? app.clientSecret?.trim() : undefined;
    const c = this.d.store.add(
      { service: this.id, name: account.trim().slice(0, 80) || this.def.name, clientId, groups },
      secret || undefined,
    );
    return { kind: "oauth", connection: { provider: this.id, id: c.id }, url: this.startSignIn(c, redirect, by) };
  }

  /** A sign-in URL for an existing connection (to sign in again). */
  signInAgain(id: string, by?: string): string {
    const c = this.connection(id);
    const redirect = this.d.redirect();
    if (!redirect) throw new Error("The gateway isn't ready for sign-ins yet. Try again in a moment.");
    return this.startSignIn(c, redirect, by);
  }

  /** Where sign-ins come back, to register in the person's app; undefined until the gateway listens. */
  redirectUrl(): string | undefined {
    return this.d.redirect();
  }

  /** Whether this service offers a device-code sign-in for our scopes (#306): Microsoft does, Google doesn't. */
  get offersDeviceCode(): boolean {
    return this.d.urls.device !== undefined;
  }

  /**
   * Starts a device-code sign-in (#306) for a connection: the code to show and where to type it. Polls in the
   * background until it's done, it expires, a newer one starts, or `stopDeviceSignIns` runs. One per connection.
   */
  async startDeviceSignIn(
    id: string,
    signal: AbortSignal,
  ): Promise<{ userCode: string; verificationUri: string; expiresAt: number }> {
    const c = this.connection(id);
    const endpoint = this.d.urls.device;
    if (!endpoint) throw new Error(`${this.def.name} doesn't offer signing in with a code for these permissions.`);
    const scopes = [...new Set([...this.def.baseScopes, ...c.groups.flatMap((g) => this.def.scopes[g])])];
    const code = await startDeviceCode(endpoint, this.client(c), scopes, signal, this.now());
    this.devices.get(id)?.controller.abort();
    const run: DeviceRun = { controller: new AbortController(), status: { status: "waiting" } };
    this.devices.set(id, run);
    void this.pollDevice(c, code.deviceCode, code.interval, code.expiresAt, run);
    return { userCode: code.userCode, verificationUri: code.verificationUri, expiresAt: code.expiresAt };
  }

  /** How a connection's device-code sign-in is going. */
  deviceSignIn(id: string): DeviceSignInStatus {
    return this.devices.get(id)?.status ?? { status: "none" };
  }

  /** Stops every device-code sign-in (on shutdown). */
  stopDeviceSignIns(): void {
    for (const run of this.devices.values()) run.controller.abort();
  }

  private async pollDevice(
    c: OwnAppConnection,
    deviceCode: string,
    interval: number,
    until: number,
    run: DeviceRun,
  ): Promise<void> {
    const signal = run.controller.signal;
    let wait = interval;
    const end = (status: DeviceSignInStatus) => {
      if (this.devices.get(c.id) === run) run.status = status;
    };
    try {
      while (!signal.aborted) {
        await sleep(wait * 1000, signal);
        if (this.now() >= until) {
          end({ status: "failed", message: "The code ran out. Start again." });
          return;
        }
        if (!this.d.store.get(c.id)) return;
        const got = await pollDeviceCode(
          this.d.urls.oauth,
          this.client(c),
          deviceCode,
          AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
          this.now(),
        );
        if (got === "pending") continue;
        if (got === "slow_down") {
          wait += 5;
          continue;
        }
        this.d.store.setTokens(c.id, got);
        const who = await this.def.whoAmI(this.api(c.id), AbortSignal.timeout(30_000)).catch((err: unknown) => {
          console.warn(`couldn't read who signed in to ${c.name}`, err instanceof Error ? err.message : err);
          return undefined;
        });
        if (who) this.d.store.update(c.id, { account: who });
        end({ status: "done", message: `Connected to ${c.name}${who ? ` as ${who}` : ""}.` });
        return;
      }
    } catch (err) {
      if (signal.aborted) return;
      const message = this.clean(c.id, `Couldn't finish signing in to ${c.name}: ${describe(err)}`);
      console.warn(message);
      end({ status: "failed", message });
    } finally {
      // A finished run stays to report how it went; only a stopped one goes.
      if (signal.aborted && this.devices.get(c.id) === run) this.devices.delete(c.id);
    }
  }

  private startSignIn(c: OwnAppConnection, redirect: string, by: string | undefined): string {
    this.sweep();
    for (const [s, p] of this.pending) if (p.connectionId === c.id) this.pending.delete(s);
    const state = randomBytes(24).toString("base64url");
    const { verifier, challenge } = pkcePair();
    this.pending.set(state, {
      connectionId: c.id,
      verifier,
      redirect,
      until: this.now() + OWN_APP_SIGN_IN_MS,
      ...(by ? { by } : {}),
    });
    const scopes = [...this.def.baseScopes, ...c.groups.flatMap((g) => this.def.scopes[g])];
    return authorizeUrl(this.d.urls.oauth, {
      clientId: c.clientId,
      redirect,
      scopes: [...new Set(scopes)],
      state,
      challenge,
      ...(this.def.extraAuthorizeParams ? { extra: this.def.extraAuthorizeParams } : {}),
    });
  }

  private sweep(): void {
    const now = this.now();
    for (const [s, p] of this.pending) if (p.until < now) this.pending.delete(s);
  }

  /** Whether a returning state is one of this source's sign-ins. */
  owns(state: string): boolean {
    this.sweep();
    return this.pending.has(state);
  }

  /** The browser came back: swap the code for tokens. Says how it went, for the browser's page. */
  async finishSignIn(
    state: string,
    code: string | undefined,
    error: string | undefined,
    signal: AbortSignal = AbortSignal.timeout(30_000),
    caller?: string,
  ): Promise<{ ok: boolean; message: string }> {
    this.sweep();
    const p = this.pending.get(state);
    this.pending.delete(state);
    const c = p ? this.d.store.get(p.connectionId) : undefined;
    if (!p || !c) return { ok: false, message: "This sign-in has expired. Start it again from SmartyPrompts." };
    // A browser signed in as someone else can't finish another person's sign-in (#306).
    if (caller !== undefined && p.by !== undefined && caller !== p.by) {
      return { ok: false, message: "This sign-in was started by someone else. Start your own from SmartyPrompts." };
    }
    if (error || !code) {
      return { ok: false, message: `${this.def.name} didn't sign you in${error ? ` (${error.slice(0, 200)})` : ""}.` };
    }
    try {
      const tokens = await exchangeCode(
        this.d.urls.oauth,
        this.client(c),
        { code, verifier: p.verifier, redirect: p.redirect },
        signal,
        this.now(),
      );
      this.d.store.setTokens(c.id, tokens);
      const who = await this.def.whoAmI(this.api(c.id), signal).catch((err: unknown) => {
        console.warn(`couldn't read who signed in to ${c.name}`, err instanceof Error ? err.message : err);
        return undefined;
      });
      if (who) this.d.store.update(c.id, { account: who });
      return {
        ok: true,
        message: `Connected to ${c.name}${who ? ` as ${who}` : ""}. You can close this tab and go back to SmartyPrompts.`,
      };
    } catch (err) {
      return { ok: false, message: this.clean(c.id, `Couldn't finish signing in to ${c.name}: ${describe(err)}`) };
    }
  }

  private connection(id: string): OwnAppConnection {
    const c = this.d.store.get(id);
    if (!c || c.service !== this.id) throw new Error(`There's no ${this.def.name} connection "${id.slice(0, 80)}".`);
    return c;
  }

  private client(c: OwnAppConnection): OAuthClient {
    const secret = this.d.store.clientSecret(c.id);
    return { clientId: c.clientId, ...(secret ? { clientSecret: secret } : {}) };
  }

  /**
   * A live access token for a connection, refreshed when it's about to run out. For other features that use the same
   * sign-in (the Gmail and Outlook mailboxes, #280). Throws with a message to show when there's no usable sign-in.
   */
  async accessToken(id: string, signal: AbortSignal, force = false): Promise<string> {
    const c = this.connection(id);
    const saved = this.d.store.tokens(id);
    if (!saved) throw new Error(`${c.name} isn't signed in. Sign in again in Settings › Connected apps.`);
    if (!force && saved.expiresAt - EXPIRY_MARGIN_MS > this.now()) return saved.accessToken;
    let running = this.refreshing.get(id);
    if (!running) {
      running = refreshTokens(this.d.urls.oauth, this.client(c), saved, signal, this.now())
        .then((t) => {
          this.d.store.setTokens(id, t);
          return t;
        })
        .finally(() => this.refreshing.delete(id));
      this.refreshing.set(id, running);
    }
    return (await running).accessToken;
  }

  /**
   * The scopes a connection's sign-in granted (#385), as the service listed them; undefined when it didn't say or
   * there's no sign-in. An email bridge needs the send scope.
   */
  grantedScopes(id: string): string[] | undefined {
    const scope = this.d.store.tokens(id)?.scope;
    return scope ? scope.split(/\s+/).filter(Boolean) : undefined;
  }

  /** The connections of this service that include a tool group (a mailbox picks from the "mail" ones). */
  connections(group?: OwnAppGroup): OwnAppConnection[] {
    return this.d.store.list(this.id).filter((c) => !group || c.groups.includes(group));
  }

  /** The API with a connection's token: one retry with a fresh token after a 401. */
  api(id: string): OwnAppApi {
    const request = async (method: string, path: string, body: unknown, signal: AbortSignal): Promise<Response> => {
      const url = new URL(path, this.d.urls.api);
      const send = async (force: boolean) => {
        const token = await this.accessToken(id, signal, force);
        const headers: Record<string, string> = { authorization: `Bearer ${token}`, accept: "application/json" };
        if (body !== undefined) headers["content-type"] = "application/json";
        return fetch(url, {
          method,
          headers,
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          signal,
        });
      };
      let res = await send(false);
      if (res.status === 401) {
        await res.body?.cancel();
        res = await send(true);
      }
      if (!res.ok) {
        const text = await readCapped(res, 20_000).catch(() => "");
        throw new Error(`${this.def.name} answered ${res.status}: ${apiError(text)}`);
      }
      return res;
    };
    return {
      json: async (method, path, body, signal = AbortSignal.timeout(30_000)) => {
        const res = await request(method, path, body, signal);
        const text = await readCapped(res, MAX_BODY);
        return text ? (JSON.parse(text) as unknown) : {};
      },
      text: async (path, signal = AbortSignal.timeout(30_000)) =>
        readCapped(await request("GET", path, undefined, signal), MAX_BODY),
    };
  }

  private clean(id: string, text: string): string {
    const t = this.d.store.tokens(id);
    const secret = this.d.store.clientSecret(id);
    const values: Record<string, string> = {};
    if (t?.accessToken) values.ACCESS = t.accessToken;
    if (t?.refreshToken) values.REFRESH = t.refreshToken;
    if (secret) values.CLIENT_SECRET = secret;
    return redact(text, values);
  }

  async prepare(botId: string, signal: AbortSignal, owner?: DataOwner): Promise<RunPrepared> {
    signal.throwIfAborted();
    const mine = this.d.store
      .list(this.id)
      .filter((c) => (!c.bots || c.bots.includes(botId)) && usesConnection(owner, c.shared));
    const missing: RunPrepared["missing"] = [];
    const apps = [];
    for (const c of mine) {
      if (!this.d.store.tokens(c.id)) {
        missing.push({ name: c.name, why: "not signed in" });
        continue;
      }
      const conn = { provider: this.id, id: c.id };
      apps.push({
        id: c.id,
        name: c.name,
        tools: await this.tools(conn, signal),
        call: (tool: string, args: Record<string, unknown>, opts: Omit<CallContext, "botId">) =>
          this.call(conn, tool, args, { ...opts, botId }),
      });
    }
    const access = accessFrom(apps);
    return access ? { access, missing } : { missing };
  }

  async tools(conn: ConnectionRef, signal: AbortSignal): Promise<ToolSpec[]> {
    signal.throwIfAborted();
    const c = this.connection(conn.id);
    return this.def.tools
      .filter((t) => c.groups.includes(t.group))
      .map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
        readOnly: t.readOnly,
        permission: t.readOnly ? "allow" : "ask",
      }));
  }

  async call(conn: ConnectionRef, name: string, args: Record<string, unknown>, ctx: CallContext): Promise<ToolResult> {
    const c = this.connection(conn.id);
    if (c.bots && !c.bots.includes(ctx.botId)) return { ok: false, text: `This bot can't use ${c.name}.` };
    const tool = this.def.tools.find((t) => t.name === name && c.groups.includes(t.group));
    if (!tool) return { ok: false, text: `${c.name} has no tool named ${name.slice(0, 80)}.` };
    // Sending and creating always ask (FR-INT-1), whatever else is set.
    if (!tool.readOnly) {
      const decision = await ctx.requestApproval(
        {
          tool: `${c.name}: ${tool.name}`,
          summary: tool.describe ? tool.describe(args) : tool.description,
          input: args,
        },
        ctx.signal,
      );
      if (!decision.allow) return { ok: false, text: `The user denied this: ${decision.reason}` };
    }
    try {
      const out = await tool.run(this.api(c.id), args, ctx.signal);
      return { ok: true, text: cut(this.clean(c.id, typeof out === "string" ? out : JSON.stringify(out, null, 1))) };
    } catch (err) {
      if (ctx.signal.aborted) return { ok: false, text: "Stopped." };
      return { ok: false, text: this.clean(c.id, `${c.name}: ${describe(err)}`) };
    }
  }
}

const describe = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Waits, or rejects when `signal` fires; doesn't keep the process alive. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const t = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    t.unref();
    const stop = () => {
      clearTimeout(t);
      reject(signal.reason);
    };
    signal.addEventListener("abort", stop, { once: true });
  });
}

/** The message in a Google or Graph error body, short. */
function apiError(text: string): string {
  try {
    const body = JSON.parse(text) as { error?: { message?: unknown } | string; error_description?: unknown };
    const e = body.error;
    const msg = typeof e === "string" ? e : typeof e?.message === "string" ? e.message : body.error_description;
    if (typeof msg === "string" && msg) return msg.slice(0, 300);
  } catch {
    // Not JSON: the start of the text.
  }
  return text.slice(0, 200) || "no details";
}

/** Reads a string argument, or throws a message the model can act on. */
export function str(args: Record<string, unknown>, key: string, required = true): string | undefined {
  const v = args[key];
  if (v === undefined || v === null || v === "") {
    if (required) throw new Error(`Give ${key}.`);
    return undefined;
  }
  if (typeof v !== "string") throw new Error(`${key} must be text.`);
  return v;
}

/** A whole number argument within bounds, or the default. */
export function count(args: Record<string, unknown>, key: string, fallback: number, max: number): number {
  const v = args[key];
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1) return fallback;
  return Math.min(v, max);
}

/** Text list argument ("a@x.com, b@y.com" or an array). */
export function list(args: Record<string, unknown>, key: string): string[] {
  const v = args[key];
  if (Array.isArray(v))
    return v.filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => x.trim());
  if (typeof v === "string")
    return v
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
  return [];
}
