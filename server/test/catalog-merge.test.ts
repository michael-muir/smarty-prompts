// The one catalog (#291): the same app from several sources merged into one entry, sources in order of preference,
// categories mapped onto the catalog's own, and the built-in list's entries well formed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CATALOG } from "../src/connectors/tools.ts";
import { appKey, CATEGORIES, categoryOf, mergeCatalog } from "../src/integrations/catalog.ts";
import type { CatalogApp } from "../src/integrations/types.ts";

test("catalog: the same app from several sources is one entry, built-in first", () => {
  const apps: CatalogApp[] = [
    { id: "slack", name: "Slack", description: "Team messaging.", source: "pipedream", category: "Communication" },
    { id: "linear", name: "Linear", description: "", source: "composio", category: "Developer tools" },
    {
      id: "linear",
      name: "Linear",
      description: "Issues, projects and cycles",
      source: "builtin",
      category: "Productivity",
    },
    { id: "monday", name: "monday.com", description: "Work OS", source: "pipedream" },
    { id: "monday", name: "Monday.com", description: "Boards", source: "builtin", category: "Productivity" },
    { id: "linear", name: "Linear", description: "", source: "composio" },
  ];
  const merged = mergeCatalog(apps);
  assert.deepEqual(
    merged.map((a) => [a.name, a.category, a.offers.map((o) => o.source)]),
    [
      ["Linear", "Productivity", ["builtin", "composio"]],
      ["Monday.com", "Productivity", ["builtin", "pipedream"]],
      ["Slack", "Communication", ["pipedream"]],
    ],
  );
  assert.equal(merged[0]?.description, "Issues, projects and cycles");
});

test("catalog: app keys and categories", () => {
  assert.equal(appKey("Monday.com"), appKey("monday"));
  assert.equal(appKey("Hugging Face"), "huggingface");
  assert.equal(categoryOf("Developer tools"), "Developer tools");
  assert.equal(categoryOf("developer-tools"), "Developer tools");
  assert.equal(categoryOf("Communication"), "Communication");
  assert.equal(categoryOf("Payment Processing"), "Finance");
  assert.equal(categoryOf("CRM"), "Sales and support");
  assert.equal(categoryOf(undefined), "Other");
  assert.equal(categoryOf("Astrology"), "Other");
});

test("catalog: built-in entries have unique ids and names, https addresses and a known category", () => {
  assert.ok(CATALOG.length >= 19, "more hosted servers than before");
  assert.equal(new Set(CATALOG.map((c) => c.id)).size, CATALOG.length);
  assert.equal(new Set(CATALOG.map((c) => appKey(c.name))).size, CATALOG.length);
  for (const c of CATALOG) {
    assert.match(c.url, /^https:\/\//, c.id);
    assert.ok(CATEGORIES.includes(c.category as (typeof CATEGORIES)[number]), `${c.id}: ${c.category}`);
  }
});
