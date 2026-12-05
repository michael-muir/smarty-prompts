// The integrations routes (#171-#173), under /api/v1/integrations: the catalog, API sources and catalog connections,
// the optional catalogs' credentials, and per-bot access. Only http.ts calls this; keys are never sent back.
import type { SecretStore } from "../secrets.ts";
import type { ApiAuth, ApiSourceStore } from "./api-sources.ts";
import { allApps, CATEGORIES, mergeCatalog } from "./catalog.ts";
import type { CatalogConnectionStore } from "./catalog-store.ts";
import { COMPOSIO_SECRET, PIPEDREAM_SECRET } from "./index.ts";
import { OwnAppIntegrations } from "./own-app/provider.ts";
import { OWN_APP_GROUPS, type OwnAppStore } from "./own-app/store.ts";
import { parsePipedreamCredentials } from "./pipedream.ts";
import type { AppRef, IntegrationProvider, IntegrationProviderId } from "./types.ts";

export interface IntegrationRouteDeps {
  providers: ReadonlyMap<IntegrationProviderId, IntegrationProvider>;
  apiSources: ApiSourceStore;
  catalogConnections: CatalogConnectionStore;
  /** Google and Microsoft connections (#289, #290). */
  ownAppStore?: OwnAppStore;
  secrets: SecretStore;
  /** Whether a bot id exists, for per-bot access. */
  isBot(id: string): boolean;
  /** Whether the caller may see a bot (#307); a connection only lists those. Every bot when left out (local mode). */
  seesBot?(id: string): boolean;
  /** The account making the request (#306); none for the local app. */
  by?: string;
}

export type RouteResult = { status: number; body?: unknown };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const bad = (error: string): RouteResult => ({ status: 400, body: { error } });
const AUTH_SCHEMES = ["none", "bearer", "header", "query"] as const;

function readAuth(v: unknown): ApiAuth | string | undefined {
  if (v === undefined) return undefined;
  if (!isRecord(v)) return "auth must be {scheme, name?}";
  const scheme = AUTH_SCHEMES.find((s) => s === v.scheme);
  if (!scheme) return "auth.scheme must be none, bearer, header or query";
  if (v.name !== undefined && (typeof v.name !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(v.name))) {
    return "auth.name must be a header or parameter name";
  }
  return { scheme, ...(typeof v.name === "string" ? { name: v.name } : {}) };
}

/** An app to connect from request input: only the sources these routes manage. */
function readApp(v: unknown): AppRef | string {
  if (!isRecord(v)) return "app must be an object";
  if (v.provider === "composio" || v.provider === "pipedream") {
    if (typeof v.appId !== "string" || !/^[A-Za-z0-9_.-]{1,100}$/.test(v.appId)) return "app.appId must be an app slug";
    return { provider: v.provider, appId: v.appId };
  }
  if (v.provider === "google" || v.provider === "microsoft") {
    if (typeof v.clientId !== "string" || !/^[A-Za-z0-9._-]{4,200}$/.test(v.clientId.trim())) {
      return "app.clientId must be your app's client ID";
    }
    if (v.clientSecret !== undefined && (typeof v.clientSecret !== "string" || v.clientSecret.length > 500)) {
      return "app.clientSecret must be text";
    }
    const groups = Array.isArray(v.groups) ? OWN_APP_GROUPS.filter((g) => (v.groups as unknown[]).includes(g)) : [];
    if (!groups.length) return "app.groups must name mail, calendar or files";
    return {
      provider: v.provider,
      clientId: v.clientId.trim(),
      ...(typeof v.clientSecret === "string" && v.clientSecret.trim() ? { clientSecret: v.clientSecret.trim() } : {}),
      groups,
    };
  }
  if (v.provider === "openapi" || v.provider === "graphql") {
    if (typeof v.url !== "string" || !/^https?:\/\//.test(v.url)) return "app.url must be an http(s) URL";
    const auth = readAuth(v.auth);
    if (typeof auth === "string") return auth;
    if (v.secret !== undefined && (typeof v.secret !== "string" || v.secret.length > 4000))
      return "app.secret must be text";
    if (v.provider === "openapi" && v.baseUrl !== undefined) {
      if (typeof v.baseUrl !== "string" || !/^https?:\/\//.test(v.baseUrl)) return "app.baseUrl must be an http(s) URL";
    }
    const common = {
      url: v.url,
      ...(auth ? { auth } : {}),
      ...(typeof v.secret === "string" && v.secret ? { secret: v.secret } : {}),
    };
    return v.provider === "openapi"
      ? { provider: "openapi", ...common, ...(typeof v.baseUrl === "string" ? { baseUrl: v.baseUrl } : {}) }
      : { provider: "graphql", ...common };
  }
  return "app.provider must be openapi, graphql, composio, pipedream, google or microsoft";
}

const configured = (secrets: SecretStore, account: string): boolean => {
  try {
    return Boolean(secrets.get(account));
  } catch {
    return false;
  }
};

/** Where Google and Microsoft sign-ins come back, to register in the person's app, and which offer a code (#306). */
function signInInfo(providers: IntegrationRouteDeps["providers"]) {
  const redirects: Partial<Record<"google" | "microsoft", string>> = {};
  const deviceCode: ("google" | "microsoft")[] = [];
  for (const id of ["google", "microsoft"] as const) {
    const p = providers.get(id);
    if (!(p instanceof OwnAppIntegrations)) continue;
    const url = p.redirectUrl();
    if (url) redirects[id] = url;
    if (p.offersDeviceCode) deviceCode.push(id);
  }
  return { redirects, deviceCode };
}

/**
 * Handles one request under /integrations (`rest` is what follows it), or undefined when no route matches.
 * `query` is the URL's search params; `body` the parsed JSON body (read by http.ts).
 */
export async function integrationRoute(
  d: IntegrationRouteDeps,
  method: string,
  rest: string[],
  query: URLSearchParams,
  readBody: () => Promise<Record<string, unknown>>,
  signal: AbortSignal,
): Promise<RouteResult | undefined> {
  const [first, second, third, fourth] = rest;
  const sees = (id: string) => d.seesBot?.(id) ?? true;
  // null means every bot; a list shows only the bots this caller can see (#307).
  const visible = (bots: readonly string[] | null | undefined) => (bots ? bots.filter(sees) : null);

  if (method === "GET" && first === "catalog" && rest.length === 1) {
    // One list (#291): the same app from several sources is one entry with each source as an offer.
    const text = (query.get("q") ?? "").slice(0, 200);
    const category = CATEGORIES.find((c) => c === query.get("category"));
    const merged = mergeCatalog(await allApps([...d.providers.values()], text ? { text } : {}, signal));
    return {
      status: 200,
      body: {
        apps: category ? merged.filter((a) => a.category === category) : merged,
        categories: CATEGORIES.filter((c) => merged.some((a) => a.category === c)),
      },
    };
  }

  if (method === "GET" && first === "sources" && rest.length === 1) {
    return {
      status: 200,
      body: {
        sources: [...d.providers.keys()],
        composio: { configured: configured(d.secrets, COMPOSIO_SECRET) },
        pipedream: { configured: configured(d.secrets, PIPEDREAM_SECRET) },
        signIn: signInInfo(d.providers),
      },
    };
  }

  if (method === "GET" && first === "connections" && rest.length === 1) {
    return {
      status: 200,
      body: {
        connections: [
          ...d.apiSources.list().map((s) => ({
            id: s.id,
            provider: s.kind,
            name: s.name,
            url: s.url,
            tools: s.tools.length,
            bots: visible(s.bots),
            shared: s.shared === true,
          })),
          ...d.catalogConnections.list().map((c) => ({
            id: c.id,
            provider: c.provider,
            name: c.name,
            app: c.app,
            bots: visible(c.bots),
            shared: c.shared === true,
          })),
          ...(d.ownAppStore?.list() ?? []).map((c) => ({
            id: c.id,
            provider: c.service,
            name: c.name,
            groups: c.groups,
            ...(c.account ? { account: c.account } : {}),
            signedIn: d.ownAppStore?.tokens(c.id) !== undefined,
            bots: visible(c.bots),
            shared: c.shared === true,
          })),
        ],
      },
    };
  }

  if (method === "POST" && first === "connect" && rest.length === 1) {
    const body = await readBody();
    const app = readApp(body.app);
    if (typeof app === "string") return bad(app);
    if (typeof body.account !== "string" || !body.account.trim() || body.account.length > 80) {
      return bad("account must be a short name");
    }
    const provider = d.providers.get(app.provider);
    if (!provider) return bad(`There's no ${app.provider} source here.`);
    try {
      return { status: 200, body: await provider.connect(app, body.account, signal, d.by) };
    } catch (err) {
      return bad(err instanceof Error ? err.message : String(err));
    }
  }

  if (first === "connections" && second && third && rest.length >= 3) {
    const provider = second;
    const id = third;
    const api = provider === "openapi" || provider === "graphql" ? d.apiSources.get(id) : undefined;
    const cat = provider === "composio" || provider === "pipedream" ? d.catalogConnections.get(id) : undefined;
    const own = provider === "google" || provider === "microsoft" ? d.ownAppStore?.get(id) : undefined;
    const found =
      (api && api.kind === provider) || (cat && cat.provider === provider) || (own && own.service === provider);
    if (!found) return { status: 404, body: { error: "There's no such connection." } };

    if (method === "DELETE" && rest.length === 3) {
      if (api) d.apiSources.remove(id);
      else if (cat) d.catalogConnections.remove(id);
      else d.ownAppStore?.remove(id);
      return { status: 204 };
    }
    if (own && method === "POST" && fourth === "sign-in" && rest.length === 4) {
      const p = d.providers.get(own.service);
      if (!(p instanceof OwnAppIntegrations)) return bad(`There's no ${own.service} source here.`);
      try {
        return {
          status: 200,
          body: { kind: "oauth", connection: { provider: own.service, id }, url: p.signInAgain(id, d.by) },
        };
      } catch (err) {
        return bad(err instanceof Error ? err.message : String(err));
      }
    }
    if (own && fourth === "device-sign-in" && rest.length === 4 && (method === "POST" || method === "GET")) {
      const p = d.providers.get(own.service);
      if (!(p instanceof OwnAppIntegrations) || !p.offersDeviceCode) {
        return bad("This service doesn't offer signing in with a code.");
      }
      if (method === "GET") return { status: 200, body: p.deviceSignIn(id) };
      try {
        return { status: 200, body: await p.startDeviceSignIn(id, signal) };
      } catch (err) {
        return bad(err instanceof Error ? err.message : String(err));
      }
    }
    // Share with the team (#309): members' runs may then use it. http.ts lets only owners and admins change it.
    if (method === "PUT" && fourth === "shared" && rest.length === 4) {
      const body = await readBody();
      if (typeof body.shared !== "boolean") return bad("shared must be true or false");
      if (api) d.apiSources.setShared(id, body.shared);
      else if (cat) d.catalogConnections.update(id, { shared: body.shared || undefined });
      else d.ownAppStore?.update(id, { shared: body.shared });
      return { status: 200, body: { shared: body.shared } };
    }
    if (method === "PUT" && fourth === "bots" && rest.length === 4) {
      const body = await readBody();
      const bots = body.bots;
      if (bots !== null && (!Array.isArray(bots) || bots.length > 200 || !bots.every((b) => typeof b === "string"))) {
        return bad("bots must be a list of bot ids, or null for every bot");
      }
      // Ids the caller can't see stay as they were: they can't be listed, so they can't be meant to go (#307).
      const hidden = (api?.bots ?? cat?.bots ?? own?.bots ?? []).filter((b) => !sees(b));
      const list = bots === null ? undefined : [...new Set([...(bots as string[]), ...hidden])];
      const unknown = list?.find((b) => !hidden.includes(b) && !d.isBot(b));
      if (unknown) return bad(`There's no bot "${unknown.slice(0, 80)}".`);
      if (api) d.apiSources.setBots(id, list);
      else if (cat) d.catalogConnections.update(id, { bots: list });
      else d.ownAppStore?.update(id, { bots: list ?? null });
      return { status: 200, body: { bots: visible(list) } };
    }
  }

  if (first === "keys" && rest.length === 2 && (second === "composio" || second === "pipedream")) {
    const account = second === "composio" ? COMPOSIO_SECRET : PIPEDREAM_SECRET;
    if (method === "DELETE") {
      d.secrets.delete(account);
      return { status: 204 };
    }
    if (method === "PUT") {
      const body = await readBody();
      if (second === "composio") {
        if (typeof body.key !== "string" || !body.key.trim() || body.key.length > 500) return bad("key must be text");
        d.secrets.set(account, body.key.trim());
      } else {
        const value = JSON.stringify({
          clientId: body.clientId,
          clientSecret: body.clientSecret,
          projectId: body.projectId,
          environment: body.environment,
        });
        if (
          !parsePipedreamCredentials(value) ||
          (body.environment !== "development" && body.environment !== "production")
        ) {
          return bad("Give clientId, clientSecret, projectId (proj_…) and environment (development or production).");
        }
        d.secrets.set(account, value);
      }
      return { status: 200, body: { configured: true } };
    }
  }

  return undefined;
}
