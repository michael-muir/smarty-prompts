// Teams (#307): a connection lists only the bots the caller can see, and a member's edit keeps the ones they can't.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ApiSourceStore } from "../src/integrations/api-sources.ts";
import { CatalogConnectionStore } from "../src/integrations/catalog-store.ts";
import { type IntegrationRouteDeps, integrationRoute } from "../src/integrations/routes.ts";
import { MemorySecretStore } from "../src/secrets.ts";

test("integrations: a member doesn't get another person's private bot id from a connection", async () => {
  const dir = mkdtempSync(join(tmpdir(), "smarty-int-access-"));
  try {
    const secrets = new MemorySecretStore();
    const apiSources = new ApiSourceStore(dir, secrets);
    const src = apiSources.add(
      { kind: "openapi", name: "Weather", url: "https://example.com/api.json", tools: [], auth: { scheme: "none" } },
      undefined,
    );
    apiSources.setBots(src.id, ["bos-bot", "mias-private-bot"]);
    const base = { providers: new Map(), apiSources, catalogConnections: new CatalogConnectionStore(dir), secrets };
    const bo: IntegrationRouteDeps = { ...base, isBot: (id) => id === "bos-bot", seesBot: (id) => id === "bos-bot" };
    const local: IntegrationRouteDeps = { ...base, isBot: () => true };
    const sig = new AbortController().signal;
    const route = (d: IntegrationRouteDeps, method: string, path: string, body: Record<string, unknown> = {}) =>
      integrationRoute(d, method, path.split("/"), new URLSearchParams(), async () => body, sig);
    const botsOf = async (d: IntegrationRouteDeps) => {
      const r = (await route(d, "GET", "connections"))?.body as { connections: { bots: string[] | null }[] };
      return r.connections[0]?.bots;
    };

    assert.deepEqual(await botsOf(bo), ["bos-bot"]);
    assert.deepEqual(await botsOf(local), ["bos-bot", "mias-private-bot"], "local mode is unchanged");

    // Bo clears the bots he can see: the response stays filtered, and Mia's bot keeps its access.
    const put = await route(bo, "PUT", `connections/openapi/${src.id}/bots`, { bots: [] });
    assert.equal(put?.status, 200);
    assert.deepEqual(put?.body, { bots: [] });
    assert.deepEqual(apiSources.get(src.id)?.bots, ["mias-private-bot"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
