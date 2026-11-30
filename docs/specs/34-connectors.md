# #34 Connected apps (MCP connectors)

Issue: #34 · After the first release (v0.1.0), as an update · Owner decision of 2026-11-30 below

## Goal

A bot uses the user's other apps (their issue tracker, their notes, their payments dashboard) through MCP servers.
The user adds an app once in Settings, signs in if it asks, and chooses which bots get it and which of its tools need
a yes first. It works the same whichever AI runs the bot.

## Owner decision (2026-11-30)

**Custom MCP servers plus a short catalog of hosted ones that handle their own sign-in.**

- We register no OAuth apps and need no developer accounts. Remote servers sign in with the MCP standard's OAuth:
  the app registers itself with the server (dynamic client registration) and the user signs in in their browser.
- First-party Google, Microsoft and Slack connectors are left for a later issue: they need OAuth apps that the owner
  registers and, for Google's mail permissions, app verification.

## The catalog

These servers publish OAuth metadata with a registration endpoint and S256 PKCE. Each was checked on 2026-11-30 by
reading its public `/.well-known` metadata. Signing in all the way needs an account with each service, so that part
is the owner's manual check.

| App | URL |
| --- | --- |
| Linear | `https://mcp.linear.app/mcp` |
| Notion | `https://mcp.notion.com/mcp` |
| Sentry | `https://mcp.sentry.dev/mcp` |
| Atlassian (Jira, Confluence) | `https://mcp.atlassian.com/v1/mcp` |
| Stripe | `https://mcp.stripe.com` |
| Vercel | `https://mcp.vercel.com` |
| Supabase | `https://mcp.supabase.com/mcp` |
| Hugging Face | `https://huggingface.co/mcp` |
| Canva | `https://mcp.canva.com/mcp` |
| Monday.com | `https://mcp.monday.com/mcp` |

Left out because their servers don't offer registration: GitHub, Asana and Box. They need an OAuth app of ours. A user
can still add one of these as a custom server with a token in its headers.

The catalog shows each app's name and URL only: no logos, which are the services' trademarks.

## Scope

- In:
  - connectors of two kinds: a **command** (a local MCP server over stdio, with environment variables kept in the
    secret store) or a **URL** (Streamable HTTP, falling back to SSE), with OAuth sign-in or fixed headers;
  - the catalog above;
  - per-tool permissions: Allow, Ask (an approval card) or Block;
  - which bots get each connector: all, or chosen ones;
  - tools for every AI: the built-in loop, Claude, Codex and Cursor;
  - Settings › Connected apps.
- Out (and where it goes instead):
  - Google, Microsoft and Slack first-party connectors: a later issue (owner accounts);
  - MCP resources, prompts and sampling (tools only): later, if wanted;
  - running a command connector inside a bot's container: it runs on the user's computer, like the app;
  - a skills marketplace: out.

The work lands in two pull requests: the gateway, then the app.

## Design

### A connector

`<dataDir>/connectors.json` holds `{ connectors: Connector[] }`. Secrets aren't in it:

- **Command connectors' environment values:** `connector-env:<id>/<NAME>`.
- **URL connectors' header values:** `connector-header:<id>/<n>`.
- **OAuth tokens, client registration, PKCE verifier and discovery state:** `connector-oauth:<id>:<part>`.
  These go in the secret store in chunks. Windows Credential Manager holds about 1,280 characters per entry, and
  access tokens can be longer.

```ts
interface Connector {
  id: string;
  name: string;
  /** Set for catalog entries. */
  catalogId?: string;
  transport: { kind: "command"; command: string; args: string[]; envNames: string[] } | { kind: "url"; url: string; headerNames: string[] };
  enabled: boolean;
  /** "all", or the ids of the bots that get it. */
  bots: "all" | string[];
  /** Per-tool permission the user set; a tool without one uses its default. */
  permissions: Record<string, "allow" | "ask" | "block">;
  createdAt: number;
}
```

- **Default permission:** a tool that declares itself read-only (`annotations.readOnlyHint: true`) is Allow.
  Everything else is Ask.
- **Command connectors:** they run on the user's computer, in `<dataDir>/connectors/<id>/`, with only the
  environment the gateway gives child processes (`child-env.ts`) plus their own variables. Adding one is the user's
  own act in Settings. A bot can't add connectors.

### The hub (`server/src/connectors/hub.ts`)

One MCP client per enabled connector, from `@modelcontextprotocol/sdk` (`Client`, `StdioClientTransport`,
`StreamableHTTPClientTransport`, `SSEClientTransport`).

- **Lazy:** a connector is connected the first time a run needs it, and stays up. Its tools are listed then, and
  again on `notifications/tools/list_changed` and on Refresh.
- **Status:** each connector is `off`, `connecting`, `ready` (with its tools), `needs-sign-in` or `error` (with a
  message). Settings shows it.
- **Before a run:** the gateway asks for the bot's connectors to be ready, waiting at most 10 s in total. Any that
  aren't ready by then are left out of that run, and the run starts with a notice in the chat ("Linear isn't
  connected: sign in from Settings › Connected apps."). A connector that fails is logged and has its status set.
- **Stopping:** removing or disabling a connector stops it, and shutdown closes them all. Command servers are ended
  with their process tree (`stdio-rpc`'s `endAllNow`).

### Sign-in (`server/src/connectors/oauth.ts`)

`ConnectorAuth` implements the SDK's `OAuthClientProvider` over the secret store.

- **Redirect:** `http://127.0.0.1:<port>/oauth/callback` on the webhook listener (#33), whose port stays the same
  between launches. If that port ever changes, the stored client registration is dropped and the next sign-in
  registers again.
- **Client metadata:** named "SmartyPrompts", `token_endpoint_auth_method: "none"` (a public client), with the
  authorization-code and refresh-token grants.
- **Flow:**
  1. `POST /connectors/:id/sign-in` connects. The SDK discovers the server's metadata, registers the app and builds
     the authorization URL (with PKCE and a random `state`), which comes back as `{ authorizeUrl }`.
  2. The app opens that URL in the user's browser. The main process opens only `https:` URLs, or `http:` on
     loopback.
  3. The browser comes back to `/oauth/callback?code&state`. The state has to match a sign-in under way (each one
     expires after 10 minutes). The gateway finishes the sign-in (`transport.finishAuth`), connects and lists the
     tools.
  4. The browser shows "Connected to Linear. You can close this tab." A refusal or an error shows what went wrong.
- **Tokens:** the SDK refreshes them when they expire. A refresh that fails sets the status to `needs-sign-in`.
- **Sign out** deletes the tokens and the registration.

### Tools in runs (`server/src/connectors/tools.ts`)

- **Names:** `<slug>__<tool>`, where `slug` comes from the connector's name (lower case, `a-z0-9_`). Anything else
  becomes `_`, names are cut to 64 characters, and a second connector with the same slug gets a digit.
- **Description:** `"<tool description> (from <Connector>)"`.
- **Schema:** the server's own JSON Schema, as given.
- **A call:**
  - Block: refused, with "The user blocked this tool."
  - Ask: an approval card. Its tool is `<Connector>: <tool>`, and its summary is the arguments as compact JSON,
    cut to 300 characters.
  - Allow: called straight away.
  - The call stops when the run stops (`signal`), and times out after 2 minutes.
- **Results:** text content is joined. An image or audio item becomes `[image]` or `[audio]`, and a resource its URI.
  `structuredContent` comes as JSON when there's no text. `isError` makes the result a failure. All of it is cut to
  50,000 characters.
- **Each AI:**
  - The built-in loop gets the tools per run.
  - Claude: the in-process MCP server registers them with `z.fromJSONSchema`.
  - Codex: dynamic tools at thread start, so a thread started before a connector was added doesn't have it until the
    conversation starts fresh (as with #131's tools).
  - Cursor: its per-run MCP server lists them.
- `RunRequest.connectors?: ConnectorAccess` carries the run's tools and how to call them. It's bound to the bot, and
  each call goes through the permission check above.

### Gateway API (`http.ts`, token-auth)

| Route | Does |
| --- | --- |
| `GET /connectors` | Every connector with its status and tools (never a secret) |
| `GET /connectors/catalog` | The catalog |
| `POST /connectors` | Adds one: `{ name, catalogId? , transport, env?: Record<name,value>, headers?: Record<name,value>, bots? }` |
| `PATCH /connectors/:id` | `{ name?, enabled?, bots?, permissions?, env?, headers? }` |
| `DELETE /connectors/:id` | Removes it, its secrets and its tokens |
| `POST /connectors/:id/refresh` | Connects again and lists the tools |
| `POST /connectors/:id/sign-in` | `{ authorizeUrl }`, or `{ ready: true }` when no sign-in was needed |
| `POST /connectors/:id/sign-out` | Deletes the tokens |
| `GET /oauth/callback` | On the webhook listener: finishes a sign-in |

### The app

**Settings › Connected apps:**
- **Your apps:** each connector with its status ("Ready · 12 tools", "Sign in needed", "Couldn't start: …") and a
  ⋯ menu with Refresh, Sign in or Sign out, Turn off or on, and Remove. Selecting a connector opens it:
  - its tools, each with Allow, Ask or Block;
  - "Bots that can use it": All bots, or a choice of bots.
- **Add an app:** the catalog, each entry with a Connect button. "Add a custom app" opens a dialog: a name, then a
  command (with arguments and environment variables, whose values are hidden) or a URL (with optional headers).
- **Connect** adds the connector, then signs in when the server asks. The browser opens, and the page checks every
  2 s until the app is ready or 5 minutes pass.

## Interfaces

```ts
// server/src/types.ts
export type ToolPermission = "allow" | "ask" | "block";
export type ConnectorTransport =
  | { kind: "command"; command: string; args: string[]; envNames: string[] }
  | { kind: "url"; url: string; headerNames: string[] };
export interface Connector { … as above }
export type ConnectorStatus = "off" | "connecting" | "ready" | "needs-sign-in" | "error";
export interface ConnectorToolInfo { name: string; description: string; readOnly: boolean; permission: ToolPermission }
export interface PublicConnector extends Connector { status: ConnectorStatus; error?: string; tools: ConnectorToolInfo[] }
export interface CatalogEntry { id: string; name: string; url: string; description: string }
/** A run's connector tools, bound to its bot. */
export interface ConnectorAccess {
  tools: readonly { name: string; description: string; inputSchema: Record<string, unknown> }[];
  call(name: string, args: Record<string, unknown>, opts: { signal: AbortSignal; requestApproval: RunCallbacks["requestApproval"] }): Promise<{ ok: boolean; text: string }>;
}
// RunRequest
connectors?: ConnectorAccess;
```

**New dependency:** `@modelcontextprotocol/sdk` 1.32.2, pinned. It's already installed (the Claude Agent SDK
depends on that same version), so nothing new is downloaded. It's the reference MCP client, with its stdio, HTTP and
SSE transports and OAuth (discovery, registration, PKCE and refresh). Writing our own would repeat all of that.

## Test plan

| Acceptance criterion (from the issue) | Shown by |
| --- | --- |
| Catalog | `connectors.test.ts`: the catalog's entries and Connect adding one |
| OAuth sign-in | `connectors-oauth.test.ts`: a fake OAuth server and MCP server on loopback. Registration, the authorization URL with PKCE and state, the callback, tokens in the secret store (in chunks) and never in the file, refresh, and sign-out |
| Per-tool permissions | `connectors.test.ts`: Allow calls, Ask shows a card and a denial doesn't call, Block refuses, read-only tools default to Allow |
| One MCP config per bot for every provider | `connectors.test.ts`: the bot filter. Each provider's tool list includes connector tools (loop, Claude `appTools`, Codex `dynamicTools`, Cursor MCP `tools/list`) |
| Command servers | `connectors.test.ts`: a stdio test server (`test/support/mcp-server.ts`), whose environment values reach it and aren't in the file |
| Settings › Connected apps | App tests for its pure logic; review screenshots; owner's manual check of one real sign-in |

Other tests:
- a server that fails to start sets `error` and the run still starts, with a notice;
- the callback with an unknown or expired state is refused;
- results are flattened and cut;
- the tool names' slugs and their clashes;
- removing a connector deletes its secrets.

## Risks and open questions

- **A real server may refuse a loopback redirect or our metadata:** each catalog entry was checked only as far as
  its published metadata. The owner's sign-in check is the proof, and an entry that fails comes out of the catalog.
- **Prompt injection through tool results:** results are the service's data. They go to the model as tool results
  (never as instructions), and every tool that isn't read-only asks first by default.
- **Command connectors run with the user's rights.** Only the user can add one (Settings, never a bot), and the
  dialog says it runs on this computer.
