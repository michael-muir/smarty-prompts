// Integrations in runs and their routes (#171-#173): every source's tools merged for a run, each call sent to its
// source, and the /api/v1/integrations routes for keys, connections and per-bot access.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { BotRegistry } from "../src/bots.ts";
import { LocalFolderComputers } from "../src/computer.ts";
import { Gateway } from "../src/gateway.ts";
import { createHttpServer } from "../src/http.ts";
import { ApiSourceIntegrations, ApiSourceStore } from "../src/integrations/api-sources.ts";
import { CatalogConnectionStore } from "../src/integrations/catalog-store.ts";
import { ComposioIntegrations } from "../src/integrations/composio.ts";
import { COMPOSIO_SECRET } from "../src/integrations/index.ts";
import { openApiDriver } from "../src/integrations/openapi.ts";
import { IntegrationRuns } from "../src/integrations/runs.ts";
import type { IntegrationProvider, IntegrationProviderId } from "../src/integrations/types.ts";
import { Credentials, MemoryKeyStore } from "../src/keys.ts";
import { MemorySecretStore } from "../src/secrets.ts";
import { TranscriptStore } from "../src/transcript.ts";
import { ComposioEmulator } from "./emulators/composio/server.ts";

const KEY = "ck_live_0123456789abcdef";
const dirs: string[] = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "smarty-intruns-"));
  dirs.push(d);
  return d;
};

const composio = new ComposioEmulator(KEY);
let composioUrl = "";
let apiRoot = "";
const api: Server = createServer((req, res) => {
  res.writeHead(200, { "content-type": "application/json" });
  if (req.url === "/openapi.json") {
    res.end(
      JSON.stringify({
        openapi: "3.0.0",
        servers: [{ url: "/v1" }],
        paths: { "/status": { get: { operationId: "getStatus", summary: "Status" } } },
      }),
    );
  } else res.end(JSON.stringify({ up: true, path: req.url }));
});
before(async () => {
  composioUrl = await composio.start();
  await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
  apiRoot = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
});
after(async () => {
  await composio.stop();
  api.closeAllConnections();
  await new Promise<void>((r) => api.close(() => r()));
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** A stand-in for the connector hub's source: one app with one tool. */
const builtin: IntegrationProvider = {
  id: "builtin",
  prepare: async () => ({
    access: {
      tools: [{ name: "linear__get_issue", app: "Linear", tool: "get_issue", description: "Get", inputSchema: {} }],
      call: async (name) => ({ ok: true, text: `builtin ran ${name}` }),
    },
    missing: [],
  }),
  connect: async () => {
    throw new Error("unused");
  },
  tools: async () => [],
  call: async () => ({ ok: false, text: "" }),
};

function setup() {
  const dataDir = tempDir();
  const secrets = new MemorySecretStore();
  const apiSources = new ApiSourceStore(dataDir, secrets);
  const catalogConnections = new CatalogConnectionStore(dataDir);
  const providers = new Map<IntegrationProviderId, IntegrationProvider>([
    ["builtin", builtin],
    ["openapi", new ApiSourceIntegrations("openapi", { store: apiSources, driver: openApiDriver })],
    [
      "composio",
      new ComposioIntegrations({
        store: catalogConnections,
        key: () => secrets.get(COMPOSIO_SECRET),
        baseUrl: composioUrl,
      }),
    ],
  ]);
  return { dataDir, secrets, apiSources, catalogConnections, providers };
}

const signal = () => new AbortController().signal;
const allow = async () => ({ allow: true }) as const;

test("integration runs: a run gets connector, API and catalog tools, and each call goes to its source", async () => {
  const s = setup();
  s.secrets.set(COMPOSIO_SECRET, KEY);
  const openapi = s.providers.get("openapi");
  const comp = s.providers.get("composio");
  assert.ok(openapi && comp);
  await openapi.connect({ provider: "openapi", url: `${apiRoot}/openapi.json` }, "Status API", signal());
  const step = await comp.connect({ provider: "composio", appId: "github" }, "GitHub", signal());
  composio.activate(s.catalogConnections.get(step.connection.id)?.remoteId ?? "");

  const prepared = await new IntegrationRuns([...s.providers.values()]).prepare("nova", signal());
  assert.deepEqual(prepared.missing, []);
  const names = prepared.access?.tools.map((t) => t.name) ?? [];
  assert.deepEqual(names, [
    "linear__get_issue",
    "status_api__getStatus",
    "github__GITHUB_GET_A_REPOSITORY",
    "github__GITHUB_CREATE_AN_ISSUE",
  ]);
  const access = prepared.access;
  assert.ok(access);
  const opts = { signal: signal(), requestApproval: allow };
  assert.equal((await access.call("linear__get_issue", {}, opts)).text, "builtin ran linear__get_issue");
  const status = await access.call("status_api__getStatus", {}, opts);
  assert.match(status.text, /"path":"\/v1\/status"/);
  const repo = await access.call("github__GITHUB_GET_A_REPOSITORY", { owner: "o", repo: "r" }, opts);
  assert.equal(repo.ok, true);
});

test("integration runs: a source that isn't signed in is named in missing; a bot not allowed gets nothing", async () => {
  const s = setup();
  s.secrets.set(COMPOSIO_SECRET, KEY);
  const comp = s.providers.get("composio");
  assert.ok(comp);
  await comp.connect({ provider: "composio", appId: "github" }, "GitHub (work)", signal());
  const runs = new IntegrationRuns([...s.providers.values()]);
  const prepared = await runs.prepare("nova", signal());
  assert.deepEqual(prepared.missing, [{ name: "GitHub (work)", why: "Finish signing in to GitHub (work) first." }]);

  const openapi = s.providers.get("openapi");
  assert.ok(openapi);
  const conn = await openapi.connect({ provider: "openapi", url: `${apiRoot}/openapi.json` }, "Status", signal());
  s.apiSources.setBots(conn.connection.id, ["other"]);
  const forNova = await runs.prepare("nova", signal());
  assert.ok(!forNova.access?.tools.some((t) => t.name.startsWith("status__")));
});

test("integration routes: keys, connect, list, bots, disconnect", async () => {
  const s = setup();
  const dataDir = tempDir();
  const bots = new BotRegistry(dataDir, [
    { id: "nova", name: "Nova", provider: "fake", avatar: { shape: "star", color: "violet" } },
  ]);
  const store = new TranscriptStore(dataDir);
  const providers = new Map();
  const gateway = new Gateway(bots, store, providers, new LocalFolderComputers(dataDir));
  const server = createHttpServer({
    gateway,
    bots,
    store,
    providers,
    credentials: new Credentials(new MemoryKeyStore(), {}),
    integrations: {
      providers: s.providers,
      apiSources: s.apiSources,
      catalogConnections: s.catalogConnections,
      secrets: s.secrets,
    },
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/integrations`;
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(url + path, {
      method,
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, text, json: (text ? JSON.parse(text) : undefined) as Record<string, unknown> };
  };
  try {
    assert.deepEqual((await call("GET", "/sources")).json.composio, { configured: false });
    assert.equal((await call("PUT", "/keys/composio", { key: "" })).status, 400);
    const saved = await call("PUT", "/keys/composio", { key: KEY });
    assert.equal(saved.status, 200);
    assert.ok(!saved.text.includes(KEY), "a key is never sent back");
    assert.equal(s.secrets.get(COMPOSIO_SECRET), KEY);
    assert.deepEqual((await call("GET", "/sources")).json.composio, { configured: true });
    assert.equal((await call("PUT", "/keys/pipedream", { clientId: "x" })).status, 400);

    const catalog = await call("GET", "/catalog?q=git");
    assert.deepEqual(
      (catalog.json.apps as { offers: { id: string; source: string }[] }[]).flatMap((a) =>
        a.offers.map((o) => [o.source, o.id]),
      ),
      [["composio", "github"]],
    );
    assert.deepEqual(catalog.json.categories, ["Developer tools"]);
    const none = await call("GET", "/catalog?q=git&category=Finance");
    assert.deepEqual(none.json.apps, []);

    assert.equal(
      (await call("POST", "/connect", { app: { provider: "builtin", appId: "x" }, account: "A" })).status,
      400,
    );
    const step = await call("POST", "/connect", { app: { provider: "composio", appId: "github" }, account: "GitHub" });
    assert.equal(step.status, 200);
    assert.equal(step.json.kind, "oauth");
    const id = (step.json.connection as { id: string }).id;

    const listed = (await call("GET", "/connections")).json.connections as { id: string; bots: unknown }[];
    assert.deepEqual(
      listed.map((c) => [c.id, c.bots]),
      [[id, null]],
    );
    assert.equal((await call("PUT", `/connections/composio/${id}/bots`, { bots: ["ghost"] })).status, 400);
    assert.deepEqual((await call("PUT", `/connections/composio/${id}/bots`, { bots: ["nova"] })).json, {
      bots: ["nova"],
    });
    assert.deepEqual(s.catalogConnections.get(id)?.bots, ["nova"]);
    assert.equal((await call("DELETE", `/connections/openapi/${id}`)).status, 404, "the provider must match");
    assert.equal((await call("DELETE", `/connections/composio/${id}`)).status, 204);
    assert.equal(s.catalogConnections.get(id), undefined);
    assert.equal((await call("DELETE", "/keys/composio")).status, 204);
    assert.equal(s.secrets.get(COMPOSIO_SECRET), undefined);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
