// Connected apps from every source (issues 171-173): labels, the add-an-API form's checks and what it sends, the bots
// a connection may serve, and what a connect step asks next. Pure, so it's tested without a page.
import type {
  ApiAuthScheme,
  ConnectStepView,
  IntegrationApp,
  IntegrationSource,
  PipedreamKeys,
} from "../../../client/src/gateway-client.ts";

const SOURCE_LABELS: Record<IntegrationSource, string> = {
  builtin: "Built in",
  mcp: "Custom",
  openapi: "OpenAPI",
  graphql: "GraphQL",
  composio: "Composio",
  pipedream: "Pipedream",
};

export const sourceLabel = (s: IntegrationSource): string => SOURCE_LABELS[s];

export const AUTH_CHOICES = [
  { value: "none", label: "No key" },
  { value: "bearer", label: "Bearer token" },
  { value: "header", label: "In a header" },
  { value: "query", label: "In the address" },
] as const satisfies readonly { value: ApiAuthScheme; label: string }[];

export interface ApiForm {
  kind: "openapi" | "graphql";
  name: string;
  url: string;
  baseUrl: string;
  scheme: ApiAuthScheme;
  /** The header or query parameter's name. */
  param: string;
  key: string;
}

export const EMPTY_API_FORM: ApiForm = {
  kind: "openapi",
  name: "",
  url: "",
  baseUrl: "",
  scheme: "bearer",
  param: "",
  key: "",
};

const isHttp = (s: string) => /^https?:\/\/\S+$/.test(s.trim());

/** What's wrong with the form, or the app and account name to connect. */
export function apiFormRequest(f: ApiForm): { error: string } | { app: IntegrationApp; account: string } {
  const name = f.name.trim();
  if (!name) return { error: "Give the connection a name, like “Billing API”." };
  if (name.length > 80) return { error: "Use a shorter name." };
  if (!isHttp(f.url)) {
    return {
      error: f.kind === "openapi" ? "Enter the address of the API's OpenAPI document." : "Enter the GraphQL address.",
    };
  }
  if (f.kind === "openapi" && f.baseUrl.trim() && !isHttp(f.baseUrl))
    return { error: "The base address must start with https://." };
  const needsName = f.scheme === "header" || f.scheme === "query";
  if (needsName && !/^[A-Za-z0-9_-]{1,64}$/.test(f.param.trim())) {
    return {
      error:
        f.scheme === "header"
          ? "Enter the header's name, like X-Api-Key."
          : "Enter the parameter's name, like api_key.",
    };
  }
  if (f.scheme !== "none" && !f.key.trim()) return { error: "Paste the key, or choose No key." };
  const auth = { scheme: f.scheme, ...(needsName ? { name: f.param.trim() } : {}) };
  const secret = f.scheme === "none" ? undefined : f.key.trim();
  const app: IntegrationApp =
    f.kind === "openapi"
      ? {
          provider: "openapi",
          url: f.url.trim(),
          ...(f.baseUrl.trim() ? { baseUrl: f.baseUrl.trim() } : {}),
          auth,
          ...(secret ? { secret } : {}),
        }
      : { provider: "graphql", url: f.url.trim(), auth, ...(secret ? { secret } : {}) };
  return { app, account: name };
}

/** Pipedream's four values, checked, or why not. */
export function pipedreamRequest(v: {
  clientId: string;
  clientSecret: string;
  projectId: string;
  environment: string;
}): PipedreamKeys | { error: string } {
  if (!v.clientId.trim() || !v.clientSecret.trim()) return { error: "Enter the client id and secret." };
  if (!/^proj_\w+$/.test(v.projectId.trim())) return { error: "The project id starts with proj_." };
  if (v.environment !== "development" && v.environment !== "production") return { error: "Choose an environment." };
  return {
    clientId: v.clientId.trim(),
    clientSecret: v.clientSecret.trim(),
    projectId: v.projectId.trim(),
    environment: v.environment,
  };
}

/** Turning one bot on or off; null means every bot. */
export function toggleBot(bots: readonly string[] | null, all: readonly string[], botId: string): string[] | null {
  const current = bots ?? [...all];
  const next = current.includes(botId) ? current.filter((b) => b !== botId) : [...current, botId];
  return all.every((b) => next.includes(b)) ? null : next;
}

export function botsText(bots: readonly string[] | null, names: ReadonlyMap<string, string>): string {
  if (bots === null) return "Every bot";
  if (bots.length === 0) return "No bots";
  return bots.map((b) => names.get(b) ?? b).join(", ");
}

/** What the page says after Connect. */
export function stepText(step: ConnectStepView): string {
  if (step.kind === "done") return "Connected.";
  if (step.kind === "oauth") return "Finish signing in in your browser, then come back.";
  return "This app asks for values this page can't take yet. Add it as a custom app instead.";
}
