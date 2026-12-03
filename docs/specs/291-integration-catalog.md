# #291 Integration catalog: one searchable list

Issue: #291 · Milestone: Phase 9 · Requirements: FR-INT-2 · Design: TRD §8 (9-12) · Builds on: #289, #290

## Goal

Find an app shows every source (built-in hosted MCP, Google, Microsoft, Composio, Pipedream) as one list, searchable
and filterable by category, with each app once and badges saying where it can be connected from.

## Scope

- In: merging by app, categories, the route's new shape, ten more hosted MCP servers in the built-in list, the
  Find an app section (whole list on open, search, category filter, badges, a Connect per source, Show more), and
  `COMPOSIO_API_URL` / `PIPEDREAM_API_URL` so the screen can be checked against the emulators.
- Out: logos; ranking by popularity; connecting built-in apps from this list (they keep their own list under Your
  apps, which shows sign-in state).

## Design

- `server/src/integrations/catalog.ts`: `CATEGORIES` (Productivity, Communication, Developer tools, Design, Data,
  Finance, Sales and support, Other); `categoryOf(raw)` maps a source's own category (Composio's
  `meta.categories[0].name`, Pipedream's `categories[0]`, the built-in entry's) by exact name, else by keywords,
  else Other. `appKey(name)` (lower case, letters and digits, `.com`-style endings dropped) is the merge key;
  `mergeCatalog(apps)` gives one `CatalogListing {key, name, description, category, offers[]}` per key, offers in
  order of preference (built-in, Google, Microsoft, custom, Composio, Pipedream), the first source's name, the first
  non-empty description and the first real category; sorted by name.
- `GET /api/v1/integrations/catalog?q=&category=` → `{apps: CatalogListing[], categories: Category[]}`;
  `categories` lists those with apps (before the category filter), so the filter never offers an empty choice.
- `CatalogEntry.category` on built-in entries; new hosted servers: Asana, Intercom, PayPal, Square, Webflow, Wix,
  Neon, Netlify, Cloudflare Docs (all HTTPS, signing in by themselves like the others).
- UI (`IntegrationsSection.tsx` › Find an app): the list loads when the section opens; the search runs on submit;
  the Category select reloads; a status line says how many apps; each row shows the description, the source badges
  under it, and a Connect button per source that connects here (one: "Connect"; several: "Connect with Composio"…),
  or "Add it under Your apps" for built-in only; 40 rows, then Show more.

## Interfaces

- Client: `integrationCatalog(query, category?) → IntegrationCatalog {apps: IntegrationCatalogEntry[], categories}`;
  `IntegrationCatalogEntry {key, name, description, category, offers: {source, id}[]}`.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| One list with search, category filter and source badge; duplicates merged by app | `catalog-merge.test.ts` (merging, order, categories), `integration-runs.test.ts` (route: search, `categories`, category filter), `integrations-view.test.ts` (button words, count); screenshots |
| More hosted MCP entries added | `catalog-merge.test.ts` "built-in entries…" (19 entries, unique, https, known category) |
| Keyboard and screenshot checks in the PR | Playwright check against the Composio and Pipedream emulators (Chromium, Firefox, WebKit; phone, tablet, desktop; light and dark): search with Enter, Tab to Search and Category, filter, Enter on Connect opens its form; screenshots in the PR |

## Risks and open questions

- The new hosted MCP addresses come from each vendor's published docs; none was called from here. One that has
  moved fails at sign-in with the server's own message.
