# #173 7-17 Composio and Pipedream catalogs

Issue: #173 · Milestone: Phase 7 · Requirements: P-INT-2, FR-IN-3, VR-2 (with FR-IN-4, FR-IN-5) · Design: TRD §2.7, §3

## Goal

A person who has a Composio or Pipedream account can add its key, and that service's apps appear in the one
catalog of connected apps, each marked by its source. Without a key, the service is off and nothing calls it.

## Scope

- In:
  - `server/src/integrations/composio.ts` and `server/src/integrations/pipedream.ts`, each an optional
    `IntegrationProvider`.
  - `server/src/integrations/catalog.ts`: one catalog across sources.
  - A small store for these connections.
  - Emulators under `server/test/emulators/composio/` and `server/test/emulators/pipedream/`, with recorded
    fixtures and drift tests.
- Out:
  - HTTP routes and the settings UI for saving the keys and browsing the catalog. These come with the
    integrations UI, as in #171 and #172.
  - Offering these tools in runs: this waits for the change that moves runs onto `IntegrationProvider`.
  - Triggers and webhooks of either service.

## emulate.dev

I checked emulate.dev on 2026-12-01. Its emulators (package `emulate` 0.4.1) cover Vercel, GitHub, Google, Slack,
Apple, Microsoft, AWS, Okta, MongoDB Atlas, Resend and Stripe. It has no Composio or Pipedream emulator, and no
generic OAuth provider beyond its listed services. So, as VR-2 says for services it doesn't cover, both get our
own emulators. No dependency is added.

## The real APIs (from each vendor's public API reference, read 2026-12-01)

**Composio** (`https://backend.composio.dev/api/v3.1`, header `x-api-key`):

| Use | Call |
| --- | --- |
| Catalog | `GET /toolkits?search=&limit=&cursor=` → `{items: [{slug, name, meta: {description, logo, tools_count}, no_auth, auth_schemes}], next_cursor, total_pages, current_page, total_items}` |
| Auth config | `POST /auth_configs {toolkit: {slug}, auth_config: {type: "use_composio_managed_auth"}}` → `{toolkit: {slug}, auth_config: {id, auth_scheme, is_composio_managed}}` |
| Sign-in link | `POST /connected_accounts/link {auth_config_id, user_id, callback_url?}` → `{link_token, redirect_url, expires_at, connected_account_id}` |
| Account | `GET /connected_accounts/{id}` → `{id, status: INITIALIZING / INITIATED / ACTIVE / …, toolkit: {slug}}` |
| Tools | `GET /tools?toolkit_slug=&limit=&cursor=` → `{items: [{slug, name, description, input_parameters, toolkit: {slug, name}, tags, no_auth}], next_cursor, …}` |
| Run | `POST /tools/execute/{slug} {connected_account_id, user_id, arguments}` → `{data, error, successful, log_id}` |
| Errors | `{error: {message, code, slug, status}}` |

**Pipedream Connect** (`https://api.pipedream.com/v1`):

- Auth is a bearer token from `POST /oauth/token {grant_type: "client_credentials", client_id, client_secret}`,
  which returns `{access_token, token_type, expires_in}`.
- Every Connect call sends `x-pd-environment`.

| Use | Call |
| --- | --- |
| Catalog | `GET /connect/apps?q=&limit=&after=` → `{data: [{id, name_slug, name, description, auth_type, img_src, categories}], page_info: {total_count, count, start_cursor, end_cursor}}` |
| Sign-in link | `POST /connect/{project_id}/tokens {external_user_id, app_id}` → `{token, expires_at, connect_link_url}` |
| Accounts | `GET /connect/{project_id}/users/{external_user_id}/accounts?app=` → a bare array of `{id: "apn_…", name, healthy, dead, app: {name_slug}}` |
| Tools | `GET /connect/{project_id}/actions?app=&limit=&after=` → `{data: [{key, name, version, description, configurable_props: [{name, type, label, description, optional, app}], annotations}], page_info}` |
| Run | `POST /connect/{project_id}/actions/run {id, external_user_id, configured_props}`, where the app prop is `{authProvisionId}` → `{exports, os, ret}` |

## Design

### Off unless a key is saved (FR-IN-3)

Each provider reads its credentials from the secret store on every use:

- Composio: an API key.
- Pipedream: the client id, client secret, project id and environment, kept as one value.

With none saved:

- `catalog()` returns nothing and makes no request;
- `connect`, `tools` and `call` fail with "Add a Composio key in Settings first." (or Pipedream).

Credentials are never written to a file and never returned. They are cut out of every result and error
(FR-IN-4).

### Connections

`CatalogConnectionStore` keeps `<dataDir>/catalog-connections.json`. Each entry is:

- `{id, provider, app, name, remoteId?, bots?}`;
- `remoteId` is Composio's connected account id, or Pipedream's `apn_…` id once the account exists;
- one install-wide user id (`smarty-<uuid>`), made once. It is used as Composio's `user_id` and Pipedream's
  `external_user_id`.

### Connecting

- **Composio:** creates a managed auth config for the toolkit, then a sign-in link. It returns an `oauth` step
  with `redirect_url`. The connection is usable once the account is `ACTIVE`.
- **Pipedream:** creates a Connect token scoped to the app (`app_id`) and returns an `oauth` step with
  `connect_link_url`. The `apn_` account is found on first use, from the user's accounts for that app, and then
  kept.

Both finish in the browser. Until then, `tools` and `call` say "Finish signing in to <app> first."

### Tools and calls

- **Composio:**
  - Tool name: the tool's `slug`. Schema: `input_parameters`.
  - Read-only only when its tags hold `readOnlyHint`.
- **Pipedream:**
  - Tool name: the action `key`.
  - Schema: built from `configurable_props`. The `app` prop is left out and filled by the server with the
    account. `string`, `boolean`, `integer` and `string[]` keep their types; anything else is an object.
  - Read-only only when `annotations.readOnlyHint` is true.
- **Every call:**
  - anything not read-only asks the user every time;
  - allowed bots are checked (FR-IN-5);
  - the call takes the run's `AbortSignal`;
  - results are cut at 30,000 characters, with credentials redacted;
  - a run that fails (`successful: false`, or an error status) is not ok.
- **Lists:** at most 200 tools per app; catalog pages are followed up to 500 apps.

### One catalog

`allApps(providers, query, signal)` merges `builtin`, `composio` and `pipedream` apps into one list.

- Each app keeps its `source`.
- A source that is off returns nothing.
- A source that fails is logged and left out, so one service down never empties the list.
- The order is builtin first, then by name.

### Emulators (VR-2, VR-3)

`server/test/emulators/composio/` and `server/test/emulators/pipedream/` hold local HTTP servers:

- They implement the calls above, check the auth header or token and the environment header, and keep state
  (auth configs, links, accounts that become `ACTIVE` or appear when the test "signs in").
- They can script errors.
- They replay fixtures from `fixtures/recorded/*.json`. These are transcribed from each vendor's API reference
  examples; real captures need the owner's accounts, as with #162.

The drift test, per service:

- each provider parser reads the recorded responses;
- every field path the emulator returns also appears in the recorded response for that call.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Off unless a key is saved | `composio: off without a key: no catalog, no requests`, same for pipedream |
| Apps in one catalog, marked by source | `catalog: builtin, composio and pipedream apps in one list, each marked; a failing source is left out` |
| Connect (sign-in) | `composio: connecting returns the sign-in link; tools wait for ACTIVE`, `pipedream: connecting returns the Connect link; the account is found after sign-in` |
| Tools and calls; changes ask | `composio: tools come from the toolkit; a read runs, a change asks`, `pipedream: actions become tools without the app prop; running fills the account` |
| Credentials redacted (FR-IN-4) | `catalog providers: keys never in files or results` |
| Allowed bots (FR-IN-5) | `catalog providers: a bot that isn't allowed is refused` |
| Emulators and drift (VR-2, VR-3) | `composio emulator drift: ...`, `pipedream emulator drift: ...` |

## Risks and open questions

- The recorded fixtures are transcribed from the vendors' documented examples, not captured live, because
  capturing needs paid accounts. The owner can replace them, and the drift test takes a real capture unchanged.
- Composio's read-only marking relies on its tags. When a tool has none, it asks, which is the safe default.
