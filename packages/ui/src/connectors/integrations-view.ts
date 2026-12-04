// Connected apps from every source (issues 171-173): labels, the add-an-API form's checks and what it sends, the bots
// a connection may serve, and what a connect step asks next. Pure, so it's tested without a page.
import type {
  ApiAuthScheme,
  ConnectStepView,
  IntegrationApp,
  IntegrationConnection,
  IntegrationSource,
  OwnAppGroup,
  PipedreamKeys,
} from "../../../client/src/gateway-client.ts";
import type { TeamView } from "../../../contracts/src/index.ts";

const SOURCE_LABELS: Record<IntegrationSource, string> = {
  builtin: "Built in",
  mcp: "Custom",
  openapi: "OpenAPI",
  graphql: "GraphQL",
  composio: "Composio",
  pipedream: "Pipedream",
  google: "Google",
  microsoft: "Microsoft",
};

/** Google and Microsoft: connected with the person's own OAuth app (issues 289, 290). */
export type OwnAppService = "google" | "microsoft";
export const isOwnApp = (s: IntegrationSource): s is OwnAppService => s === "google" || s === "microsoft";

export const GROUP_LABELS: Record<OwnAppGroup, string> = { mail: "Mail", calendar: "Calendar", files: "Files" };

/** Whether sign-ins come back to this computer (a loopback address) rather than a server's public address (issue 306). */
export function isLoopbackRedirect(redirect: string | undefined): boolean {
  if (!redirect) return true;
  try {
    const host = new URL(redirect).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
  } catch {
    return true;
  }
}

/**
 * The steps to make the app, for where sign-ins come back (issue 306): a loopback redirect locally, the gateway's public
 * address on a server, which Google only allows for a Web application client.
 */
export function ownAppSteps(service: OwnAppService, redirect: string | undefined): string[] {
  if (isLoopbackRedirect(redirect)) return OWN_APP_SETUP[service].steps;
  if (service === "google") {
    return [
      "Open console.cloud.google.com and make a project (or pick one).",
      "Turn on the Gmail, Google Calendar and Google Drive APIs for it.",
      "Under Google Auth Platform, set up the consent screen and add yourself as a test user.",
      "Under Clients, create a client of type Web application, with the redirect URI below as an authorized redirect URI.",
      "Paste its client ID and client secret here, then Connect and sign in.",
    ];
  }
  return [
    "Open entra.microsoft.com › App registrations › New registration.",
    "Choose personal and work accounts, and add the platform Mobile and desktop applications with the redirect below.",
    "Under API permissions add Microsoft Graph: Mail.ReadWrite, Mail.Send, Calendars.ReadWrite, Files.Read, User.Read, offline_access.",
    "To sign in with a code instead, turn on Allow public client flows under Authentication.",
    "Paste the Application (client) ID here, then Connect and sign in.",
  ];
}

/** A device-code sign-in's line: the code and where to type it. */
export function deviceCodeText(code: { userCode: string; verificationUri: string }): string {
  return `Go to ${code.verificationUri} on any device and enter ${code.userCode}. This page updates when you're done.`;
}

/** The steps to make the app, shown in the connect form. */
export const OWN_APP_SETUP: Record<OwnAppService, { steps: string[]; secret: boolean; idHint: string }> = {
  google: {
    steps: [
      "Open console.cloud.google.com and make a project (or pick one).",
      "Turn on the Gmail, Google Calendar and Google Drive APIs for it.",
      "Under Google Auth Platform, set up the consent screen and add yourself as a test user.",
      "Under Clients, create a client of type Desktop app.",
      "Paste its client ID and client secret here, then Connect and sign in.",
    ],
    secret: true,
    idHint: "…apps.googleusercontent.com",
  },
  microsoft: {
    steps: [
      "Open entra.microsoft.com › App registrations › New registration.",
      "Choose personal and work accounts, and add the platform Mobile and desktop applications with the redirect http://localhost/oauth/callback.",
      "Under API permissions add Microsoft Graph: Mail.ReadWrite, Mail.Send, Calendars.ReadWrite, Files.Read, User.Read, offline_access.",
      "Paste the Application (client) ID here, then Connect and sign in.",
    ],
    secret: false,
    idHint: "00000000-0000-0000-0000-000000000000",
  },
};

export interface OwnAppForm {
  account: string;
  clientId: string;
  clientSecret: string;
  groups: OwnAppGroup[];
}

export const EMPTY_OWN_APP_FORM: OwnAppForm = {
  account: "",
  clientId: "",
  clientSecret: "",
  groups: ["mail", "calendar", "files"],
};

/** What's wrong with the form, or the app and account name to connect. */
export function ownAppRequest(
  service: OwnAppService,
  f: OwnAppForm,
): { error: string } | { app: IntegrationApp; account: string } {
  const clientId = f.clientId.trim();
  if (!/^[A-Za-z0-9._-]{4,200}$/.test(clientId)) return { error: "Paste your app's client ID." };
  if (OWN_APP_SETUP[service].secret && !f.clientSecret.trim()) return { error: "Paste your app's client secret." };
  if (!f.groups.length) return { error: "Choose at least one of mail, calendar and files." };
  const label = SOURCE_LABELS[service];
  const account = f.account.trim() ? `${label} (${f.account.trim()})` : label;
  if (account.length > 80) return { error: "Use a shorter account name." };
  const secret = OWN_APP_SETUP[service].secret ? f.clientSecret.trim() : "";
  return {
    app: { provider: service, clientId, ...(secret ? { clientSecret: secret } : {}), groups: f.groups },
    account,
  };
}

/** A connection's line: groups, who's signed in, or that it needs signing in. */
export function ownAppText(c: IntegrationConnection): string {
  const groups = (c.groups ?? []).map((g) => GROUP_LABELS[g]).join(", ");
  const who = c.signedIn === false ? "Needs signing in" : (c.account ?? "Signed in");
  return [groups, who].filter(Boolean).join(" · ");
}

export const sourceLabel = (s: IntegrationSource): string => SOURCE_LABELS[s];

/**
 * Whether Find an app connects from this source itself (issue 291). Built-in apps are added under Your apps, where
 * their own list is; custom servers and APIs have forms of their own.
 */
export const isConnectable = (s: IntegrationSource): boolean =>
  s === "composio" || s === "pipedream" || s === "google" || s === "microsoft";

/** A Connect button's words: plain when there's one way, else by source. */
export const connectLabel = (s: IntegrationSource, ways: number): string =>
  ways > 1 ? `Connect with ${SOURCE_LABELS[s]}` : "Connect";

export function catalogCountText(n: number): string {
  if (n === 0) return "Nothing found. Try other words or another category.";
  return n === 1 ? "1 app" : `${n} apps`;
}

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

/**
 * Whether to show the "Share with the team" switches (issue 309): only on a team, and only to its owner and admins,
 * who are the ones who may change them.
 */
export function showsShareSwitch(team: TeamView | undefined): boolean {
  const me = team?.me;
  return me !== null && me !== undefined && team !== undefined && team.people.length > 1 && me.role !== "member";
}

/** The note beside the switch: whose runs may use the connection. */
export const shareText = (shared: boolean | undefined): string =>
  shared ? "Everyone on the team can use it in their chats." : "Only the team owner's chats can use it.";

/** What the page says after Connect. */
export function stepText(step: ConnectStepView): string {
  if (step.kind === "done") return "Connected.";
  if (step.kind === "oauth") return "Finish signing in in your browser, then come back.";
  return "This app asks for values this page can't take yet. Add it as a custom app instead.";
}
