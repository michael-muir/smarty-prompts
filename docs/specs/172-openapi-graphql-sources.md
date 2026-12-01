# #172 7-16 OpenAPI and GraphQL sources

Issue: #172 · Milestone: Phase 7 · Requirements: P-INT-1, FR-IN-2 (with FR-IN-4, FR-IN-5) · Design: TRD §2.7

## Goal

A person can connect any HTTP API that has an OpenAPI 3 document, or any GraphQL endpoint, and its operations
become tools. Reads run; anything that changes something always asks.

## Scope

- In:
  - `server/src/integrations/api-sources.ts`: the store of API sources.
  - `server/src/integrations/openapi.ts`: the `openapi` provider.
  - `server/src/integrations/graphql.ts`: the `graphql` provider.
  - `AppRef` variants for both, and tests against local fixture servers.
- Out:
  - YAML OpenAPI documents. JSON only, so no new dependency; YAML can follow with a parser if the owner wants
    one.
  - OpenAPI 2 (Swagger) documents.
  - OAuth flows for these sources: they use a key or token.
  - HTTP routes, the settings UI, and offering these tools in runs. As in #171, they wait for the change that
    moves runs onto `IntegrationProvider` for every source.

## Design

### Store

`ApiSourceStore` keeps `<dataDir>/api-sources.json`:

```ts
interface ApiSource {
  id: string;
  kind: "openapi" | "graphql";
  name: string;              // the account label
  url: string;               // OpenAPI document URL, or the GraphQL endpoint
  baseUrl?: string;          // OpenAPI: overrides servers[0]
  auth: { scheme: "none" | "bearer" | "header" | "query"; name?: string };  // name: header or query parameter
  bots?: string[];           // allowed bots; all when absent (FR-IN-5)
  tools: ApiTool[];          // cached at connect: name, description, schema, readOnly, and how to call it
}
```

- **Credentials:** the key or token goes to the secret store that the vault and connected apps use (FR-IN-4),
  under `api-source:<id>`. It is never written to the JSON file, a tool spec, a result or an error, and it is cut
  out of every result.
- **Connecting:**
  - fetches the document (OpenAPI) or runs introspection (GraphQL);
  - caches the tools;
  - a failure keeps nothing.
- **Size limits:**
  - documents up to 5 MB;
  - at most 200 tools per source;
  - results cut at 30,000 characters.

### OpenAPI

- **Tool names:** each operation with a path and method is one tool, named by `operationId`. Without one, the
  name is `<method>_<path>`. Names are sanitized to `[A-Za-z0-9_-]{1,64}` and de-duplicated.
- **Input schema:**
  - one property per path, query or header parameter, with `required` as declared;
  - a `body` property from `requestBody` (`application/json`);
  - local `$ref`s are resolved up to a fixed depth, and cycles are cut.
- **Read or write:** `GET` and `HEAD` are read-only. Every other method is a change and always asks.
- **Calling:**
  - requests go to `baseUrl`, else `servers[0].url`, resolved against the document's URL;
  - path parameters are URL-encoded, so a call can't leave the API's base path;
  - auth is added from the secret store;
  - the call takes the run's `AbortSignal`.

### GraphQL

- **At connect:** the standard introspection query runs. A compact summary of the `Query` and `Mutation` fields
  (names, arguments, return types; up to 8,000 characters) goes into the tool descriptions.
- **Two tools:**
  - `graphql_query {query, variables?}`: read-only. It refuses a document that contains a mutation or a
    subscription.
  - `graphql_mutation {query, variables?}`: always asks.
- **Results:** a response with `errors` comes back as not ok, with the error messages.

### Permissions

| Tool | Permission |
| --- | --- |
| Read-only (OpenAPI `GET`/`HEAD`, `graphql_query`) | allow |
| Anything else | ask, always: the user's card shows the operation, method, path and arguments, with the key cut out |

A bot that isn't in `bots` is refused.

## Interfaces

```ts
type AppRef = ... // existing builtin, mcp
  | { provider: "openapi"; url: string; baseUrl?: string; auth?: ApiAuth; secret?: string }
  | { provider: "graphql"; url: string; auth?: ApiAuth; secret?: string };
interface ApiAuth { scheme: "none" | "bearer" | "header" | "query"; name?: string }
class ApiSourceIntegrations implements IntegrationProvider { constructor(id: "openapi" | "graphql", deps) }
```

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| OpenAPI 3 operations become tools (operationId, params, body) | `openapi: operations become tools with their parameters and body` (fixture document with `$ref`s) |
| GraphQL queries and mutations as tools, with the introspected schema | `graphql: introspection fills the tool descriptions` |
| Calling them | `openapi: a GET runs and fills path and query parameters`, `graphql: a query runs; errors are not ok` |
| Mutations and non-GET operations always ask | `openapi: a POST asks, and a denial never sends it`, `graphql: a mutation asks; a query that hides a mutation is refused` |
| Credentials in the secret store, redacted (FR-IN-4) | `api sources: the key is in the secret store only, and cut out of results` |
| Allowed bots (FR-IN-5) | `api sources: a bot that isn't allowed is refused` |
| Stop | `api sources: a call stops when the signal fires` |

All tests run against local fixture HTTP servers, offline.

## Risks and open questions

- The OpenAPI path takes JSON only, because YAML would need a new dependency.
