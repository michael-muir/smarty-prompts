# Integrations UI: API sources, Composio and Pipedream, in Settings › Connected apps

Issues: #171, #172, #173 (UI follow-up) · Milestone: Phase 7 · Requirements: FR-IN-1..5 · Design: TRD §2.7 ·
Builds on: #217 (`/api/v1/integrations` routes)

## Goal

People add the new kinds of connected apps without editing files: an OpenAPI or GraphQL API with its key, and apps
from Composio or Pipedream once their keys are saved. They choose which bots may use each connection.

## Scope

- In, all on Settings › Connected apps, below today's sections:
  - **Catalogs:** Composio key, and Pipedream client id, secret, project id and environment. Save and Remove; a
    saved key is never shown back, only "Saved".
  - **Add an API:** OpenAPI or GraphQL; the document or endpoint URL; for OpenAPI an optional base URL; how the
    key is sent (none, bearer, a header, a query parameter, with its name); the key; a name for the connection.
  - **Find an app:** search the combined catalog (`GET /integrations/catalog?q=`); each result shows its source
    (Built in, Composio, Pipedream). Connect asks for an account name, then follows the step the gateway returns:
    done; a browser sign-in (a link that opens in the browser: the desktop sends links to the system browser);
    a form of values (shown with the same fields as the custom-app dialog).
  - **Connections:** every API source and catalog connection with its source, tool count where known,
    **Bots:** "Every bot" or chosen bots (checkboxes), and Disconnect (with a confirm).
  - Client methods, the call map entries and their IPC shape checks for these routes.
- Out:
  - A pasted OpenAPI document (the routes take a URL; a follow-up adds a body field there first).
  - Editing an API source after adding it (remove and add again for now).

## Design

- `packages/ui/src/connectors/IntegrationsSection.tsx` holds the four parts; pure helpers in
  `packages/ui/src/connectors/integrations-view.ts` (source labels, form checks, the bots selection as
  `string[] | null`, what a connect step asks next) are tested with node:test.
- Calls: `integrationSources`, `integrationCatalog(q)`, `integrationConnections`, `connectIntegration(app, account)`,
  `removeIntegration(provider, id)`, `setIntegrationBots(provider, id, bots)`, `setComposioKey(key)`,
  `setPipedreamKeys({...})`, `removeIntegrationKey(which)`. Keys only travel to the gateway; nothing logs them, and
  the page clears its fields after saving.
- Look: the settings controls already used on the page (`Section`, `Row`, inputs, small buttons), the source shown
  as a small secondary label, tokens only. Errors from the gateway show under the section that sent them.
- Review: one new scene, `settings-integrations`, scrolled to the new sections, with fixtures for sources,
  catalog results and connections. The existing scenes stay byte-identical: the new sections sit below what
  `settings-apps` shows.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Add an OpenAPI/GraphQL source with a key | `integrations-view.test.ts` (the app the form sends; URL and name checks); `ipc.test.ts` (shapes) |
| Composio and Pipedream keys, never shown back | the page only shows "Saved"; `ipc.test.ts`; review scene |
| Catalog entries marked by source | `integrations-view.test.ts` (labels); review scene |
| Connect and disconnect | `integrations-view.test.ts` (next step for done, oauth, form); client test against the real gateway's routes |
| Per-bot access | `integrations-view.test.ts` (every bot vs chosen); `ipc.test.ts` |
| Tokens only; desktop captures unchanged | `tokens.test.ts`; `cmp` of existing captures |
