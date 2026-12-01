// Composio and Pipedream as optional catalog sources (#173), against our own emulators (emulate.dev covers neither):
// off without a key, one catalog marked by source, sign-in, tools, calls that ask, redaction, and drift.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { allApps } from "../src/integrations/catalog.ts";
import { CatalogConnectionStore } from "../src/integrations/catalog-store.ts";
import {
  ComposioIntegrations,
  parseAccountStatus,
  parseAuthConfigId,
  parseExecute,
  parseLink,
  parseToolkits,
  parseTools,
} from "../src/integrations/composio.ts";
import {
  PipedreamIntegrations,
  parseAccount,
  parseActions,
  parseApps,
  parseConnectLink,
  parseRun,
} from "../src/integrations/pipedream.ts";
import type { CallContext, IntegrationProvider } from "../src/integrations/types.ts";
import type { ApprovalRequest } from "../src/types.ts";
import { RECORDED as COMPOSIO_RECORDED, ComposioEmulator } from "./emulators/composio/server.ts";
import { RECORDED as PIPEDREAM_RECORDED, PipedreamEmulator } from "./emulators/pipedream/server.ts";

const COMPOSIO_KEY = "ck_live_0123456789abcdef";
const PD = { id: "pd_client_1", secret: "pd_secret_0123456789abcdef", project: "proj_abc123" };
const PD_CREDS = JSON.stringify({
  clientId: PD.id,
  clientSecret: PD.secret,
  projectId: PD.project,
  environment: "development",
});

const dirs: string[] = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "smarty-catalogs-"));
  dirs.push(d);
  return d;
};

const composio = new ComposioEmulator(COMPOSIO_KEY);
const pipedream = new PipedreamEmulator(PD);
let composioUrl = "";
let pipedreamUrl = "";
before(async () => {
  composioUrl = await composio.start();
  pipedreamUrl = await pipedream.start();
});
after(async () => {
  await composio.stop();
  await pipedream.stop();
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function setup(keys: { composio?: string; pipedream?: string } = { composio: COMPOSIO_KEY, pipedream: PD_CREDS }) {
  const dataDir = tempDir();
  const store = new CatalogConnectionStore(dataDir);
  return {
    dataDir,
    store,
    composio: new ComposioIntegrations({ store, key: () => keys.composio, baseUrl: composioUrl }),
    pipedream: new PipedreamIntegrations({ store, credentials: () => keys.pipedream, baseUrl: pipedreamUrl }),
  };
}

function ctx(answer: boolean, botId = "nova") {
  const asked: ApprovalRequest[] = [];
  const c: CallContext = {
    signal: new AbortController().signal,
    botId,
    requestApproval: async (r) => {
      asked.push(r);
      return answer ? { allow: true } : { allow: false, reason: "Not now" };
    },
  };
  return { c, asked };
}

const signal = () => new AbortController().signal;

test("composio: off without a key: no catalog, no requests", async () => {
  const s = setup({});
  const before = composio.calls.length;
  assert.deepEqual(await s.composio.catalog({}, signal()), []);
  await assert.rejects(s.composio.connect({ provider: "composio", appId: "github" }, "Work", signal()), /Composio key/);
  assert.equal(composio.calls.length, before);
});

test("pipedream: off without credentials: no catalog, no requests", async () => {
  const s = setup({});
  const before = pipedream.calls.length;
  assert.deepEqual(await s.pipedream.catalog({}, signal()), []);
  assert.equal(pipedream.calls.length, before);
});

test("catalog: builtin, composio and pipedream apps in one list, each marked; a failing source is left out", async () => {
  const s = setup();
  const builtin: IntegrationProvider = {
    id: "builtin",
    catalog: async () => [{ id: "linear", name: "Linear", description: "", source: "builtin" }],
    connect: async () => {
      throw new Error("unused");
    },
    tools: async () => [],
    call: async () => ({ ok: false, text: "" }),
  };
  const broken: IntegrationProvider = { ...builtin, id: "mcp", catalog: async () => Promise.reject(new Error("down")) };
  const apps = await allApps([builtin, s.composio, s.pipedream, broken], {}, signal());
  assert.deepEqual(
    apps.map((a) => [a.source, a.id]),
    [
      ["builtin", "linear"],
      ["composio", "github"],
      ["pipedream", "slack"],
    ],
  );
  const filtered = await allApps([s.composio, s.pipedream], { text: "slack" }, signal());
  assert.deepEqual(
    filtered.map((a) => a.id),
    ["slack"],
  );
});

test("composio: connecting returns the sign-in link; tools wait for ACTIVE", async () => {
  const s = setup();
  const step = await s.composio.connect({ provider: "composio", appId: "github" }, "GitHub (work)", signal());
  assert.equal(step.kind, "oauth");
  assert.ok(step.kind === "oauth" && step.url.startsWith("https://connect.example.test/link/"));
  const link = composio.calls.find((c) => c.path === "/connected_accounts/link");
  assert.match(JSON.stringify(link?.body), /"user_id":"smarty-/);
  await assert.rejects(s.composio.tools(step.connection, signal()), /Finish signing in/);
  const remote = s.store.get(step.connection.id)?.remoteId ?? "";
  composio.activate(remote);
  const tools = await s.composio.tools(step.connection, signal());
  assert.deepEqual(
    tools.map((t) => [t.name, t.permission]),
    [
      ["GITHUB_GET_A_REPOSITORY", "allow"],
      ["GITHUB_CREATE_AN_ISSUE", "ask"],
    ],
  );
});

test("composio: tools come from the toolkit; a read runs, a change asks", async () => {
  const s = setup();
  const step = await s.composio.connect({ provider: "composio", appId: "github" }, "GitHub", signal());
  composio.activate(s.store.get(step.connection.id)?.remoteId ?? "");
  composio.execute = (slug, body) => ({
    status: 200,
    body: { data: { slug, args: body.arguments, leaked: COMPOSIO_KEY }, error: null, successful: true, log_id: "l" },
  });
  try {
    const read = ctx(true);
    const r = await s.composio.call(step.connection, "GITHUB_GET_A_REPOSITORY", { owner: "o", repo: "r" }, read.c);
    assert.equal(r.ok, true);
    assert.equal(read.asked.length, 0);
    assert.ok(!r.text.includes(COMPOSIO_KEY), "the key is cut out of results");
    const before = composio.calls.length;
    const no = ctx(false);
    const denied = await s.composio.call(
      step.connection,
      "GITHUB_CREATE_AN_ISSUE",
      { owner: "o", repo: "r", title: "t" },
      no.c,
    );
    assert.equal(denied.ok, false);
    assert.equal(no.asked.length, 1);
    assert.equal(composio.calls.length, before, "a denied change sends nothing");
    composio.execute = () => ({ status: 200, body: { data: {}, error: "Repository not found", successful: false } });
    const failed = await s.composio.call(
      step.connection,
      "GITHUB_GET_A_REPOSITORY",
      { owner: "o", repo: "x" },
      ctx(true).c,
    );
    assert.equal(failed.ok, false);
    assert.match(failed.text, /not found/);
  } finally {
    composio.execute = undefined;
  }
});

test("pipedream: connecting returns the Connect link; the account is found after sign-in", async () => {
  const s = setup();
  const step = await s.pipedream.connect({ provider: "pipedream", appId: "slack" }, "Slack", signal());
  assert.ok(step.kind === "oauth" && step.url.includes("connectLink=true"));
  const token = pipedream.calls.find((c) => c.path === `/connect/${PD.project}/tokens`);
  assert.match(JSON.stringify(token?.body), /"app_id":"slack"/);
  pipedream.accounts.delete("slack");
  await assert.rejects(s.pipedream.tools(step.connection, signal()), /Finish signing in/);
  const apn = pipedream.signIn("slack");
  const tools = await s.pipedream.tools(step.connection, signal());
  assert.equal(s.store.get(step.connection.id)?.remoteId, apn, "the account is kept once found");
  assert.deepEqual(
    tools.map((t) => [t.name, t.permission]),
    [
      ["slack-send-message", "ask"],
      ["slack-list-channels", "allow"],
    ],
  );
});

test("pipedream: actions become tools without the app prop; running fills the account", async () => {
  const tokensBefore = pipedream.tokensIssued;
  const s = setup();
  const step = await s.pipedream.connect({ provider: "pipedream", appId: "slack" }, "Slack", signal());
  const apn = pipedream.signIn("slack");
  const tools = await s.pipedream.tools(step.connection, signal());
  const send = tools.find((t) => t.name === "slack-send-message");
  assert.deepEqual(Object.keys((send?.inputSchema.properties ?? {}) as object), ["channel", "text"]);
  assert.deepEqual(send?.inputSchema.required, ["channel", "text"]);
  const { c, asked } = ctx(true);
  const r = await s.pipedream.call(
    step.connection,
    "slack-send-message",
    { channel: "C1", text: "hi", slack: "forged" },
    c,
  );
  assert.equal(r.ok, true);
  assert.equal(asked.length, 1, "sending a message asks");
  const run = pipedream.calls.at(-1)?.body as { configured_props: Record<string, unknown>; id: string };
  assert.equal(run.id, "slack-send-message");
  assert.deepEqual(run.configured_props.slack, { authProvisionId: apn }, "the model can't pick the account");
  const list = ctx(true);
  await s.pipedream.call(step.connection, "slack-list-channels", {}, list.c);
  assert.equal(list.asked.length, 0, "a read runs without asking");
  assert.equal(pipedream.tokensIssued - tokensBefore, 1, "the token is reused");
});

test("catalog providers: keys never in files or results", async () => {
  const s = setup();
  const step = await s.pipedream.connect({ provider: "pipedream", appId: "slack" }, "Slack", signal());
  pipedream.signIn("slack");
  pipedream.run = () => ({ status: 200, body: { exports: {}, os: [], ret: { echo: PD.secret } } });
  try {
    const r = await s.pipedream.call(step.connection, "slack-list-channels", {}, ctx(true).c);
    assert.ok(!r.text.includes(PD.secret));
  } finally {
    pipedream.run = undefined;
  }
  const saved = readFileSync(join(s.dataDir, "catalog-connections.json"), "utf8");
  assert.ok(!saved.includes(PD.secret) && !saved.includes(COMPOSIO_KEY));
});

test("catalog providers: a bot that isn't allowed is refused", async () => {
  const s = setup();
  const step = await s.pipedream.connect({ provider: "pipedream", appId: "slack" }, "Slack", signal());
  s.store.update(step.connection.id, { bots: ["other"] });
  const r = await s.pipedream.call(step.connection, "slack-list-channels", {}, ctx(true).c);
  assert.equal(r.ok, false);
  assert.match(r.text, /can't use/);
});

// ---------- drift: our parsers read the recorded examples, and the emulators send nothing the APIs don't ----------

function paths(value: unknown, prefix = "", into = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const v of value) paths(v, `${prefix}[]`, into);
  else if (typeof value === "object" && value !== null) {
    for (const [k, v] of Object.entries(value)) {
      const p = prefix ? `${prefix}.${k}` : k;
      into.add(p);
      // Tool schemas are free-form JSON Schema, and run outputs are per tool: not part of the API's shape.
      if (!/input_parameters|output_parameters|^data$|ret$|exports$/.test(p)) paths(v, p, into);
    }
  }
  return into;
}

const extraPaths = (emitted: unknown, recorded: unknown) => {
  const known = paths(recorded);
  return [...paths(emitted)].filter((p) => !known.has(p));
};

test("composio emulator drift: parsers read the recorded examples, and the emulator stays within them", async () => {
  const r = COMPOSIO_RECORDED;
  assert.deepEqual(
    parseToolkits(r.toolkits).apps.map((a) => a.id),
    ["github"],
  );
  assert.equal(parseTools(r.tools).tools.length, 2);
  assert.equal(parseAuthConfigId(r.auth_config), "ac_1a2b3c4d5e6f");
  assert.equal(parseLink(r.link).accountId, "ca_9z8y7x6w5v4u");
  assert.equal(parseAccountStatus(r.account), "ACTIVE");
  assert.equal(parseExecute(r.execute).ok, true);

  const get = async (path: string, init?: RequestInit) =>
    (
      await fetch(`${composioUrl}${path}`, {
        ...init,
        headers: { "x-api-key": COMPOSIO_KEY, "content-type": "application/json" },
      })
    ).json();
  assert.deepEqual(extraPaths(await get("/toolkits"), r.toolkits), []);
  assert.deepEqual(extraPaths(await get("/tools?toolkit_slug=github"), r.tools), []);
  const ac = await get("/auth_configs", { method: "POST", body: JSON.stringify({ toolkit: { slug: "github" } }) });
  assert.deepEqual(extraPaths(ac, r.auth_config), []);
  const link = (await get("/connected_accounts/link", { method: "POST", body: "{}" })) as {
    connected_account_id: string;
  };
  assert.deepEqual(extraPaths(link, r.link), []);
  assert.deepEqual(extraPaths(await get(`/connected_accounts/${link.connected_account_id}`), r.account), []);
});

test("pipedream emulator drift: parsers read the recorded examples, and the emulator stays within them", async () => {
  const r = PIPEDREAM_RECORDED;
  assert.deepEqual(
    parseApps(r.apps).apps.map((a) => a.id),
    ["slack"],
  );
  assert.equal(parseActions(r.actions).actions.length, 2);
  assert.match(parseConnectLink(r.connect_token), /connectLink=true/);
  assert.equal(parseAccount(r.accounts), "apn_kVh9AoD");
  assert.equal(parseRun(r.run).ok, true);

  const tokenRes = await fetch(`${pipedreamUrl}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ grant_type: "client_credentials", client_id: PD.id, client_secret: PD.secret }),
  });
  const token = (await tokenRes.json()) as { access_token: string };
  assert.deepEqual(extraPaths(token, r.oauth_token), []);
  const headers = {
    authorization: `Bearer ${token.access_token}`,
    "x-pd-environment": "development",
    "content-type": "application/json",
  };
  const get = async (path: string, init?: RequestInit) =>
    (await fetch(`${pipedreamUrl}${path}`, { ...init, headers })).json();
  assert.deepEqual(extraPaths(await get("/connect/apps"), r.apps), []);
  assert.deepEqual(extraPaths(await get(`/connect/${PD.project}/actions?app=slack`), r.actions), []);
  const tok = await get(`/connect/${PD.project}/tokens`, {
    method: "POST",
    body: JSON.stringify({ external_user_id: "u" }),
  });
  assert.deepEqual(extraPaths(tok, r.connect_token), []);
  pipedream.signIn("drift");
  assert.deepEqual(extraPaths(await get(`/connect/${PD.project}/users/u/accounts?app=drift`), r.accounts), []);
  const run = await get(`/connect/${PD.project}/actions/run`, {
    method: "POST",
    body: JSON.stringify({ id: "x", external_user_id: "u" }),
  });
  assert.deepEqual(extraPaths(run, r.run), []);
});
