// Connected apps behind IntegrationProvider (#171): the builtin catalog and its sign-in, a custom MCP server's tools
// and calls through the user's permissions, and its values kept out of everything the interface returns.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ConnectorHub } from "../src/connectors/hub.ts";
import { ConnectorStore } from "../src/connectors/store.ts";
import { ConnectorIntegrations } from "../src/integrations/connectors.ts";
import type { CallContext } from "../src/integrations/types.ts";
import { MemorySecretStore } from "../src/secrets.ts";
import type { ApprovalRequest } from "../src/types.ts";
import { startOAuthServer } from "./support/mcp-oauth-server.ts";

const SERVER = fileURLToPath(new URL("./support/mcp-server.ts", import.meta.url));
const live = () => new AbortController().signal;

function setup(catalog?: { id: string; name: string; url: string; description: string }[]) {
  const dir = mkdtempSync(join(tmpdir(), "smarty-integrations-"));
  const store = new ConnectorStore(dir, new MemorySecretStore());
  const hub = new ConnectorHub({ store, callbackBase: () => "http://127.0.0.1:1" });
  const deps = { store, hub, ...(catalog ? { catalog } : {}) };
  return {
    dir,
    store,
    builtin: new ConnectorIntegrations("builtin", deps),
    mcp: new ConnectorIntegrations("mcp", deps),
    cleanup: async () => {
      await hub.closeAll();
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}

function ctx(botId: string, allow: boolean): CallContext & { asked: ApprovalRequest[] } {
  const asked: ApprovalRequest[] = [];
  return {
    asked,
    botId,
    signal: live(),
    requestApproval: async (req) => {
      asked.push(req);
      return allow ? { allow: true } : { allow: false, reason: "Not that one" };
    },
  };
}

test("integrations: the builtin catalog lists and filters apps; mcp has none", async () => {
  const t = setup();
  try {
    assert.ok(t.builtin.catalog);
    const all = await t.builtin.catalog({}, live());
    assert.ok(all.some((a) => a.id === "linear" && a.source === "builtin"));
    assert.deepEqual(
      (await t.builtin.catalog({ text: "jira" }, live())).map((a) => a.id),
      ["atlassian"],
    );
    assert.equal(t.mcp.catalog, undefined);
    await assert.rejects(t.builtin.connect({ provider: "builtin", appId: "nope" }, "x", live()), /no app "nope"/);
    await assert.rejects(t.mcp.connect({ provider: "builtin", appId: "linear" }, "x", live()), /mcp source/);
  } finally {
    await t.cleanup();
  }
});

test("integrations: connecting a catalog app starts its sign-in", { timeout: 60_000 }, async () => {
  const oauth = await startOAuthServer();
  const t = setup([{ id: "tracker", name: "Tracker", url: oauth.mcpUrl, description: "Issues" }]);
  try {
    const step = await t.builtin.connect({ provider: "builtin", appId: "tracker" }, "Tracker (work)", live());
    assert.equal(step.kind, "oauth");
    assert.ok(step.kind === "oauth");
    assert.equal(new URL(step.url).searchParams.get("code_challenge_method"), "S256");
    const saved = t.store.get(step.connection.id);
    assert.equal(saved?.name, "Tracker (work)");
    assert.equal(saved?.catalogId, "tracker");
    await assert.rejects(t.mcp.tools(step.connection, live()), /no mcp connection/, "each source keeps its own");
  } finally {
    await t.cleanup();
    await oauth.close();
  }
});

test("integrations: a custom MCP server's tools and calls, through the user's permissions", {
  timeout: 60_000,
}, async () => {
  const t = setup();
  try {
    const step = await t.mcp.connect(
      {
        provider: "mcp",
        transport: { kind: "command", command: process.execPath, args: [SERVER] },
        env: { TEST_NOTES_TOKEN: "from-the-keychain" },
      },
      "Notes",
      live(),
    );
    assert.equal(step.kind, "done");
    const conn = step.connection;
    const tools = await t.mcp.tools(conn, live());
    assert.deepEqual(tools.map((x) => x.name).sort(), ["add_note", "broken", "echo", "read_env"]);
    const echo = tools.find((x) => x.name === "echo");
    assert.deepEqual([echo?.readOnly, echo?.permission], [true, "allow"]);
    assert.equal(tools.find((x) => x.name === "add_note")?.permission, "ask");
    assert.ok(echo?.inputSchema.type === "object");

    // Credentials (FR-IN-4): in the secret store, never in the file or the specs, cut out of results.
    assert.ok(!readFileSync(join(t.dir, "connectors.json"), "utf8").includes("from-the-keychain"));
    assert.ok(!JSON.stringify(tools).includes("from-the-keychain"));
    assert.equal((await t.mcp.call(conn, "read_env", {}, ctx("nova", true))).text, "token=[secret TEST_NOTES_TOKEN]");

    // Permissions (FR-IN-5): ask, deny, block, and only the bots it's for.
    assert.deepEqual(await t.mcp.call(conn, "echo", { text: "hi" }, ctx("nova", true)), { ok: true, text: "echo: hi" });
    const denied = ctx("nova", false);
    const r = await t.mcp.call(conn, "add_note", { title: "Milk" }, denied);
    assert.equal(r.ok, false);
    assert.match(r.text, /denied this: Not that one/);
    assert.equal(denied.asked[0]?.tool, "Notes: add_note");
    t.store.update(conn.id, { permissions: { echo: "block" } });
    assert.match((await t.mcp.call(conn, "echo", { text: "x" }, ctx("nova", true))).text, /blocked/);
    t.store.update(conn.id, { bots: ["pixel"] });
    assert.match((await t.mcp.call(conn, "add_note", { title: "x" }, ctx("nova", true))).text, /took Notes away/);
    assert.match((await t.mcp.call(conn, "nope", {}, ctx("pixel", true))).text, /no tool called "nope"/);
  } finally {
    await t.cleanup();
  }
});

test("integrations: a server that won't start isn't kept, and the error says why", { timeout: 60_000 }, async () => {
  const t = setup();
  const warn = console.warn;
  console.warn = () => {};
  try {
    await assert.rejects(
      t.mcp.connect(
        { provider: "mcp", transport: { kind: "command", command: process.execPath, args: ["-e", "process.exit(3)"] } },
        "Ghost",
        live(),
      ),
      /Ghost couldn't connect/,
    );
    assert.deepEqual(t.store.list(), []);
  } finally {
    console.warn = warn;
    await t.cleanup();
  }
});
