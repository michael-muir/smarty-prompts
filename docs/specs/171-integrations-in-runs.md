# Integrations in runs, and their routes

Refs: #171, #172, #173 · Requirements: FR-IN-1…FR-IN-5 · Design: TRD §2.7

Depends on #209 (OpenAPI and GraphQL) and #214 (Composio and Pipedream), which are not merged yet. The code PR
is stacked on them.

## Goal

A run gets the tools of every connected app through `IntegrationProvider`, whatever the source. The server
gets routes to manage the sources. Built-in and MCP apps behave exactly as they do today, cards included.

## Scope

- In:
  - `IntegrationProvider.prepare(botId, signal)`;
  - `server/src/integrations/runs.ts`, which merges every source's run tools;
  - the gateway taking that instead of the hub;
  - `/api/v1/integrations/…` routes.
- Out:
  - the Settings UI (agent A);
  - moving the existing `/connectors` routes. They stay as they are, and builtin and MCP apps are still managed
    there.

## Design

- **`prepare` on each provider:** `prepare?(botId, signal): Promise<{ access?: ConnectorAccess; missing }>` is
  what one bot's run gets from that source. It has the shape the gateway already uses.
  - `builtin` returns `ConnectorHub.prepare`, which covers builtin and MCP connectors with today's names,
    permissions, cards and "isn't available" notes. `mcp` returns nothing, so no connector appears twice.
  - `openapi` and `graphql` return the cached tools of the sources this bot may use.
  - `composio` and `pipedream` list the tools of this bot's connections. A source that is off, or not signed in,
    or that fails, goes in `missing` with the reason.
  - Every call goes through the provider's own `call`: approval for changes, allowed bots, redaction.
- **`IntegrationRuns.prepare`:**
  - runs every provider's `prepare` within the same 3-second budget the hub uses today;
  - merges their tools; a name already taken gets a number;
  - routes each call to its source.
  - The gateway's `useConnectors` takes anything with `prepare`, so run behaviour is unchanged when only builtin
    and MCP apps are connected.
- **Tool names:** each source's tools are named `<app slug>__<tool>`, like connectors are today.

## Routes (also without the `/api/v1` prefix)

| Route | What |
| --- | --- |
| `GET /integrations/catalog?q=` | One catalog, each app with its `source` |
| `GET /integrations/sources` | Which sources exist, and whether Composio and Pipedream have keys (never the keys) |
| `GET /integrations/connections` | API sources and catalog connections: id, provider, name, app or URL, allowed bots |
| `POST /integrations/connect {app, account}` | `app` is an `AppRef` for `openapi`, `graphql`, `composio` or `pipedream`; returns the `ConnectStep` |
| `DELETE /integrations/connections/:provider/:id` | Removes the connection and its key |
| `PUT /integrations/connections/:provider/:id/bots {bots: string[] \| null}` | Per-bot access (FR-IN-5); `null` means every bot |
| `PUT /integrations/keys/composio {key}`, `DELETE` | Saves or removes the Composio key in the secret store |
| `PUT /integrations/keys/pipedream {clientId, clientSecret, projectId, environment}`, `DELETE` | Saves or removes the Pipedream credentials in the secret store |

Input is validated, and a bad request gets a 400 with the reason. Keys are never echoed back.

## Test plan

| Check | Shown by |
| --- | --- |
| A run gets every source's tools, routed to each source | `integration runs: a run gets connector, API and catalog tools, and each call goes to its source` |
| Builtin and MCP unchanged | existing `connectors.test.ts` and `routines`/`gateway` tests pass unchanged |
| A source not ready is named | `integration runs: a source that isn't signed in is named in missing` |
| Routes | `integration routes: keys, connect, list, bots, disconnect` |
