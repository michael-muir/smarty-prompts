// The IntegrationProvider contract (#171, TRD §2.7): what every source of connected apps supplies.

import type { DataOwner } from "../teams/owner.ts";
import type { ConnectorAccess, NewConnector, RunCallbacks, ToolPermission } from "../types.ts";
import type { ApiAuth } from "./api-sources.ts";
import type { OwnAppGroup } from "./own-app/store.ts";

export type IntegrationProviderId =
  | "builtin"
  | "mcp"
  | "openapi"
  | "graphql"
  | "composio"
  | "pipedream"
  | "google"
  | "microsoft";

export interface CatalogQuery {
  /** Words to match in an app's name or description; all apps when absent. */
  text?: string;
}

export interface CatalogApp {
  id: string;
  name: string;
  description: string;
  source: IntegrationProviderId;
  /** The source's own category name (mapped onto the catalog's by `categoryOf`). */
  category?: string;
}

/** The app to connect: a catalog entry, or a custom MCP server (its values go to the secret store). */
export type AppRef =
  | { provider: "builtin"; appId: string }
  | {
      provider: "mcp";
      transport: NewConnector["transport"];
      env?: Record<string, string>;
      headers?: Record<string, string>;
    }
  /** An OpenAPI 3 document (JSON) and its key (#172); the key goes to the secret store. */
  | { provider: "openapi"; url: string; baseUrl?: string; auth?: ApiAuth; secret?: string }
  /** A GraphQL endpoint and its key (#172). */
  | { provider: "graphql"; url: string; auth?: ApiAuth; secret?: string }
  /** An app from an optional catalog (#173), by its slug there. */
  | { provider: "composio" | "pipedream"; appId: string }
  /** Google or Microsoft with the person's own OAuth app (#289, #290): its client ID and the tool groups to ask for. */
  | { provider: "google" | "microsoft"; clientId: string; clientSecret?: string; groups: OwnAppGroup[] };

/** The connection's name, as the user tells accounts apart ("Linear (work)"). */
export type AccountLabel = string;

export interface ConnectionRef {
  provider: IntegrationProviderId;
  id: string;
}

/** What connecting needs next: nothing, a browser sign-in, or a form of values. */
export type ConnectStep =
  | { kind: "done"; connection: ConnectionRef }
  | { kind: "oauth"; connection: ConnectionRef; url: string }
  | { kind: "form"; connection: ConnectionRef; fields: { name: string; label: string; secret: boolean }[] };

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnly: boolean;
  permission: ToolPermission;
}

export interface ToolResult {
  ok: boolean;
  /** With the connection's secrets cut out. */
  text: string;
}

/** Who is calling, for the per-app permissions (FR-IN-5): the bot, and how to ask the user. */
export interface CallContext {
  signal: AbortSignal;
  botId: string;
  requestApproval: RunCallbacks["requestApproval"];
}

/** What one bot's run gets from a source: its tools, and the apps that couldn't be made ready, with why. */
export interface RunPrepared {
  access?: ConnectorAccess;
  missing: { name: string; why: string }[];
}

export interface IntegrationProvider {
  readonly id: IntegrationProviderId;
  /** The tools this source gives one bot's run, ready within `signal` (which also carries the run's time budget). */
  /** `owner`: whose connected apps the run gets (#285); undefined in local mode. */
  prepare?(botId: string, signal: AbortSignal, owner?: DataOwner): Promise<RunPrepared>;
  catalog?(query: CatalogQuery, signal: AbortSignal): Promise<CatalogApp[]>;
  /** `by`: the account starting it (#306), so a sign-in it starts can only come back to that person. */
  connect(app: AppRef, account: AccountLabel, signal: AbortSignal, by?: string): Promise<ConnectStep>;
  tools(conn: ConnectionRef, signal: AbortSignal): Promise<ToolSpec[]>;
  call(conn: ConnectionRef, tool: string, args: Record<string, unknown>, ctx: CallContext): Promise<ToolResult>;
}
