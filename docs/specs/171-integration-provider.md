# #171 IntegrationProvider; built-in catalog and MCP wrapped

Issue: #171 · Milestone: Phase 7 · Every device, any backend · Requirements: FR-IN-1, FR-IN-4, FR-IN-5 · Design: TRD §2.7

## Goal

One interface for every source of connected apps: list apps, connect an account, list its tools, call a tool. The
connected apps of #34 become its first two providers, with no change in behavior:

- `builtin`: the catalog of hosted MCP servers that handle their own sign-in.
- `mcp`: custom MCP servers, started by a command or reached at a URL.

## Scope

- In: `server/src/integrations/types.ts` (the interface), `server/src/integrations/connectors.ts` (the `builtin` and
  `mcp` providers over `ConnectorStore` and `ConnectorHub`), `server/test/integrations.test.ts`.
- Out:
  - Moving the interface to `packages/contracts`: that comes with the shared-contracts package.
  - OpenAPI, GraphQL, Composio and Pipedream providers: each has its own issue.
  - Switching the HTTP routes, the settings UI and runs to the interface: they keep using the hub until a second kind
    of provider needs a shared path.

## Design

| Interface | `builtin` | `mcp` |
| --- | --- | --- |
| `catalog(query)` | `CATALOG`, filtered by name and description | none (custom servers aren't listed) |
| `connect(app, account)` | Creates a connector from the catalog entry, named by the account label; `hub.signIn` returns the sign-in URL, or done | Creates a connector from the given command or URL (values go to the secret store) and connects it; a URL server that asks for sign-in gets a sign-in step |
| `tools(conn)` | `hub.ensure`, then the tools with their schema, read-only hint and the user's permission | same |
| `call(conn, tool, args, ctx)` | `hub.callTool`, the same checks runs use today: removed, turned off, not this bot's, blocked, ask | same |

The one change to existing code: the hub's private `call` becomes a public `callTool(botId, connector, toolName,
args, opts)`, which finds the tool by name, and `access()` uses it. A small `toolSpecs(id)` returns the listed tools
with their schemas. Runs behave as before.

`call` takes a context `{ signal, botId, requestApproval }` instead of a bare signal (TRD §2.7 shows only the
signal). Per-app permissions (FR-IN-5) need to know which bot is asking and how to ask the user.

Credentials (FR-IN-4) stay where #34 keeps them. Environment values, headers and OAuth tokens live in the secret
store, never in `connectors.json`, and are cut out of tool results and errors. The interface never returns them.

## Interfaces

```ts
type IntegrationProviderId = "builtin" | "mcp" | "openapi" | "graphql" | "composio" | "pipedream";
interface CatalogQuery { text?: string }
interface CatalogApp { id: string; name: string; description: string; source: IntegrationProviderId }
type AppRef =
  | { provider: "builtin"; appId: string }
  | { provider: "mcp"; transport: NewConnector["transport"]; env?; headers? };
type AccountLabel = string; // the connection's name, e.g. "Linear (work)"
interface ConnectionRef { provider: IntegrationProviderId; id: string }
type ConnectStep =
  | { kind: "done"; connection: ConnectionRef }
  | { kind: "oauth"; connection: ConnectionRef; url: string }
  | { kind: "form"; connection: ConnectionRef; fields: { name: string; label: string; secret: boolean }[] };
interface ToolSpec { name; description; inputSchema; readOnly: boolean; permission: ToolPermission }
interface ToolResult { ok: boolean; text: string }
interface CallContext { signal: AbortSignal; botId: string; requestApproval: RunCallbacks["requestApproval"] }
interface IntegrationProvider {
  readonly id: IntegrationProviderId;
  catalog?(query, signal): Promise<CatalogApp[]>;
  connect(app, account, signal): Promise<ConnectStep>;
  tools(conn, signal): Promise<ToolSpec[]>;
  call(conn, tool, args, ctx): Promise<ToolResult>;
}
```

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| FR-IN-1: list apps, start sign-in, list tools, call a tool | `integrations.test.ts`: the builtin catalog and its filter; a builtin connect returns the sign-in URL (local OAuth server); an mcp connect, its tools, a call |
| FR-IN-4: credentials stay in the secret store | test: an mcp env value isn't in `connectors.json` or any returned spec, and is cut out of a result |
| FR-IN-5: per-app permissions | test: a blocked tool is refused; an ask tool asks, and a denial is reported; a bot without the app is refused |
| No behavior change | `connectors.test.ts` passes unchanged |

## Risks and open questions

- None for the owner: the providers wrap existing behavior, and nothing user-facing switches to them yet.
