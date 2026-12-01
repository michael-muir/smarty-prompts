// Connected apps (#34): the store and its secrets, tool names and results, a command server's tools through the
// user's permissions, signing in to a URL server with OAuth, and the tools reaching runs and every AI.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BotRegistry } from "../src/bots.ts";
import { LocalFolderComputers } from "../src/computer.ts";
import { ConnectorHub } from "../src/connectors/hub.ts";
import { ChunkedSecrets, ConnectorError, ConnectorStore } from "../src/connectors/store.ts";
import { argsSummary, CATALOG, resultText, runToolName, slugOf, slugs } from "../src/connectors/tools.ts";
import { Gateway } from "../src/gateway.ts";
import { connectorHosted, runToolNamed, runTools } from "../src/hosted-tools.ts";
import { createHttpServer, createWebhookServer } from "../src/http.ts";
import { Credentials, MemoryKeyStore } from "../src/keys.ts";
import { codexDynamicTools } from "../src/providers/codex.ts";
import { ourToolCall } from "../src/providers/cursor.ts";
import type { ProviderRegistry } from "../src/providers/index.ts";
import { RoutineStore } from "../src/routines/store.ts";
import { MemorySecretStore } from "../src/secrets.ts";
import { TranscriptStore } from "../src/transcript.ts";
import type {
  AgentProvider,
  ApprovalDecision,
  ApprovalRequest,
  ConnectorAccess,
  PublicConnector,
  RunCallbacks,
  RunOutcome,
  RunRequest,
} from "../src/types.ts";
import { startOAuthServer } from "./support/mcp-oauth-server.ts";

const SERVER = fileURLToPath(new URL("./support/mcp-server.ts", import.meta.url));
const tempDir = () => mkdtempSync(join(tmpdir(), "smarty-connectors-"));
const quiet = <T>(fn: () => Promise<T>): Promise<T> => {
  const saved = { warn: console.warn, log: console.log };
  console.warn = () => {};
  console.log = () => {};
  return fn().finally(() => {
    console.warn = saved.warn;
    console.log = saved.log;
  });
};

// ---------- The store ----------

test("connectors: chunked secrets hold long values over several entries and drop them all", () => {
  const raw = new MemorySecretStore();
  const chunks = new ChunkedSecrets(raw);
  const long = "x".repeat(ChunkedSecrets.CHUNK * 2 + 5);
  chunks.set("a", long);
  assert.equal(chunks.get("a"), long);
  assert.ok([...raw.values.values()].every((v) => v.length <= ChunkedSecrets.CHUNK));
  chunks.set("a", "short");
  assert.equal(chunks.get("a"), "short");
  assert.equal(raw.values.size, 2, "the old parts went");
  chunks.delete("a");
  assert.equal(raw.values.size, 0);
  assert.equal(chunks.get("a"), undefined);
});

test("connectors: saved with their secret values in the secret store, never in the file", () => {
  const dir = tempDir();
  try {
    const secrets = new MemorySecretStore();
    const store = new ConnectorStore(dir, secrets);
    const cmd = store.create({
      name: " Notes ",
      transport: { kind: "command", command: "node", args: ["server.js"] },
      env: { NOTES_TOKEN: "s3cret-value" },
    });
    const url = store.create({
      name: "Tracker",
      transport: { kind: "url", url: "https://mcp.example.com/mcp" },
      headers: { Authorization: "Bearer hdr-value" },
      bots: ["nova"],
    });
    store.setOAuth(url.id, "tokens", { access_token: "tok-value" });
    const file = readFileSync(join(dir, "connectors.json"), "utf8");
    for (const secret of ["s3cret-value", "hdr-value", "tok-value"]) assert.ok(!file.includes(secret), secret);
    const again = new ConnectorStore(dir, secrets);
    assert.equal(again.get(cmd.id)?.name, "Notes");
    assert.deepEqual(again.env(cmd), { NOTES_TOKEN: "s3cret-value" });
    assert.deepEqual(again.headers(url), { Authorization: "Bearer hdr-value" });
    assert.deepEqual(
      again.forBot("pixel").map((c) => c.name),
      ["Notes"],
      "Tracker is Nova's only",
    );
    // "" keeps a saved value; a name left out goes.
    again.update(cmd.id, { env: { NOTES_TOKEN: "" } });
    assert.deepEqual(again.env(cmd), { NOTES_TOKEN: "s3cret-value" });
    // A refused change leaves every saved value where it was.
    assert.throws(() => again.update(cmd.id, { env: { NEW_ONE: "" } }), /Give NEW_ONE a value/);
    assert.deepEqual(again.env(again.get(cmd.id) ?? cmd), { NOTES_TOKEN: "s3cret-value" });
    again.update(cmd.id, { env: {} });
    assert.deepEqual(again.env(again.get(cmd.id) ?? cmd), {});
    again.remove(url.id);
    again.remove(cmd.id);
    assert.equal(secrets.values.size, 0, "every secret went with them");
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("connectors: bad input is refused in words", () => {
  const dir = tempDir();
  try {
    const store = new ConnectorStore(dir, new MemorySecretStore());
    const url = (u: string) => store.create({ name: "A", transport: { kind: "url", url: u } });
    assert.throws(() => url("http://mcp.example.com"), /https/);
    assert.throws(() => url("https://user:pw@mcp.example.com"), /header/);
    assert.throws(() => url("not a url"), /MCP URL/);
    assert.doesNotThrow(() => url("http://127.0.0.1:9000/mcp"), "http on this computer is fine");
    assert.throws(() => store.create({ name: "", transport: { kind: "command", command: "x" } }), ConnectorError);
    assert.throws(
      () => store.create({ name: "A", transport: { kind: "command", command: "x" }, env: { PATH: "x" } }),
      /reserved/,
    );
    assert.throws(
      () => store.create({ name: "A", transport: { kind: "url", url: "https://a.example" }, env: { A_B: "x" } }),
      /command/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

// ---------- Names and results ----------

test("connectors: tool names, results and card summaries", () => {
  assert.equal(slugOf("Hugging Face"), "hugging_face");
  assert.equal(slugOf("Café ☕"), "cafe");
  assert.equal(slugOf("!!!"), "app");
  const s = slugs([
    { id: "1", name: "Linear" },
    { id: "2", name: "linear" },
  ]);
  assert.deepEqual([...s.values()], ["linear", "linear2"]);
  assert.equal(runToolName("linear", "create.issue"), "linear__create_issue");
  assert.equal(runToolName("x", "y".repeat(100)).length, 51, "with Claude's mcp__smarty__ prefix, 64");
  assert.deepEqual(
    resultText({ content: [{ type: "text", text: "a" }, { type: "image" }, { type: "text", text: "b" }] }),
    {
      ok: true,
      text: "a\n[image]\nb",
    },
  );
  assert.deepEqual(resultText({ isError: true, content: [{ type: "text", text: "nope" }] }), {
    ok: false,
    text: "nope",
  });
  assert.equal(resultText({ content: [], structuredContent: { n: 1 } }).text, '{"n":1}');
  assert.match(
    resultText({ content: [{ type: "text", text: "z".repeat(60_000) }] }).text,
    /cut: the result was longer\)$/,
  );
  assert.equal(argsSummary({}), "(no arguments)");
  assert.equal(argsSummary({ title: "t".repeat(400) }).length, 300);
  assert.ok(CATALOG.length >= 8);
  assert.ok(CATALOG.every((c) => c.url.startsWith("https://")));
});

// ---------- A command server, through the hub ----------

const approver = (allow: boolean) => {
  const asked: ApprovalRequest[] = [];
  const requestApproval = async (req: ApprovalRequest): Promise<ApprovalDecision> => {
    asked.push(req);
    return allow ? { allow: true } : { allow: false, reason: "Not that one." };
  };
  return { asked, requestApproval };
};

function hubSetup() {
  const dir = tempDir();
  const secrets = new MemorySecretStore();
  const store = new ConnectorStore(dir, secrets);
  const hub = new ConnectorHub({ store, callbackBase: () => "http://127.0.0.1:1" });
  return {
    dir,
    store,
    hub,
    secrets,
    cleanup: async () => {
      await hub.closeAll();
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}

const call = (access: ConnectorAccess, name: string, args: Record<string, unknown>, allow = true) => {
  const a = approver(allow);
  return access
    .call(name, args, { signal: new AbortController().signal, requestApproval: a.requestApproval })
    .then((r) => ({ ...r, asked: a.asked }));
};

test("hub: a command server's tools, through the user's permissions", { timeout: 60_000 }, async () => {
  const t = hubSetup();
  try {
    const c = t.store.create({
      name: "Notes",
      transport: { kind: "command", command: process.execPath, args: [SERVER] },
      env: { TEST_NOTES_TOKEN: "from-the-keychain" },
    });
    const { access, missing } = await t.hub.prepare("nova", new AbortController().signal, 30_000);
    assert.deepEqual(missing, []);
    assert.ok(access);
    assert.deepEqual(access.tools.map((x) => x.name).sort(), [
      "notes__add_note",
      "notes__broken",
      "notes__echo",
      "notes__read_env",
    ]);
    const view = t.hub.view(c);
    assert.equal(view.status, "ready");
    assert.equal(view.tools.find((x) => x.name === "echo")?.permission, "allow", "read-only: allowed");
    assert.equal(view.tools.find((x) => x.name === "add_note")?.permission, "ask", "the rest: ask");

    const echo = await call(access, "notes__echo", { text: "hi" });
    assert.deepEqual([echo.ok, echo.text, echo.asked.length], [true, "echo: hi", 0]);
    // The value reached the server; what comes back has it cut out, like any of the app's secrets.
    assert.equal((await call(access, "notes__read_env", {})).text, "token=[secret TEST_NOTES_TOKEN]");
    const broken = await call(access, "notes__broken", {});
    assert.deepEqual([broken.ok, broken.text], [false, "the notebook is locked"]);

    const denied = await call(access, "notes__add_note", { title: "Milk" }, false);
    assert.equal(denied.ok, false);
    assert.match(denied.text, /denied this: Not that one/);
    assert.equal(denied.asked[0]?.tool, "Notes: add_note");
    assert.equal(denied.asked[0]?.summary, '{"title":"Milk"}');
    const allowed = await call(access, "notes__add_note", { title: "Milk" });
    assert.deepEqual([allowed.ok, allowed.text], [true, 'Added "Milk".']);

    // Changed while the run goes: the next call follows the new permission.
    t.store.update(c.id, { permissions: { echo: "block", add_note: "allow" } });
    assert.match((await call(access, "notes__echo", { text: "x" })).text, /blocked/);
    assert.equal((await call(access, "notes__add_note", { title: "Eggs" })).asked.length, 0);
    const next = await t.hub.prepare("nova", new AbortController().signal);
    assert.ok(!next.access?.tools.some((x) => x.name === "notes__echo"), "a blocked tool isn't offered");

    // Taken from this bot, or removed, mid-run: the run's next call is refused, and nothing starts again.
    t.store.update(c.id, { bots: ["pixel"] });
    assert.match((await call(access, "notes__add_note", { title: "x" })).text, /took Notes away/);
    t.store.update(c.id, { bots: "all" });

    // Only the bots it's for.
    t.store.update(c.id, { bots: ["pixel"] });
    assert.deepEqual(await t.hub.prepare("nova", new AbortController().signal), { missing: [] });
  } finally {
    await t.cleanup();
  }
});

test("hub: a server that won't start says why, and the run goes on without it", { timeout: 60_000 }, async () => {
  const t = hubSetup();
  try {
    t.store.create({
      name: "Ghost",
      transport: { kind: "command", command: process.execPath, args: ["-e", "process.exit(3)"] },
    });
    const r = await quiet(() => t.hub.prepare("nova", new AbortController().signal, 20_000));
    assert.equal(r.access, undefined);
    assert.equal(r.missing[0]?.name, "Ghost");
    const c = t.store.list()[0];
    assert.ok(c);
    assert.equal(t.hub.view(c).status, "error");
  } finally {
    await t.cleanup();
  }
});

// ---------- Signing in ----------

test("sign-in: register, authorize with PKCE, come back, keep the tokens in chunks, refresh, sign out", {
  timeout: 60_000,
}, async () => {
  const oauth = await startOAuthServer();
  const dir = tempDir();
  const secrets = new MemorySecretStore();
  const store = new ConnectorStore(dir, secrets);
  const routines = new RoutineStore(dir, secrets);
  let port = 0;
  const hub = new ConnectorHub({ store, callbackBase: () => `http://127.0.0.1:${port}` });
  const listener = createWebhookServer({
    routines,
    gateway: { runRoutine: () => assert.fail("no routine") },
    connectors: { store, hub },
  });
  await new Promise<void>((r) => listener.listen(0, "127.0.0.1", r));
  port = (listener.address() as AddressInfo).port;
  try {
    const c = store.create({ name: "Tracker", transport: { kind: "url", url: oauth.mcpUrl } });
    // Before signing in: the run is told to sign in.
    const before = await quiet(() => hub.prepare("nova", new AbortController().signal));
    assert.match(before.missing[0]?.why ?? "", /sign in from Settings/);
    assert.equal(hub.view(c).status, "needs-sign-in");

    const started = await quiet(() => hub.signIn(c));
    assert.ok("authorizeUrl" in started);
    const authorize = new URL(started.authorizeUrl);
    assert.equal(authorize.searchParams.get("redirect_uri"), `http://127.0.0.1:${port}/oauth/callback`);
    assert.equal(authorize.searchParams.get("code_challenge_method"), "S256");
    assert.ok(authorize.searchParams.get("state"));
    assert.equal(oauth.registered.length, 1, "the app registered itself");

    // A stranger's state is refused.
    const wrong = await fetch(`http://127.0.0.1:${port}/oauth/callback?code=x&state=nope`);
    assert.equal(wrong.status, 400);
    assert.match(await wrong.text(), /expired/);

    // The browser comes back.
    // A bot's run connects in the background meanwhile: it mustn't spoil the sign-in under way.
    const meanwhile = await quiet(() => hub.prepare("nova", new AbortController().signal));
    assert.equal(meanwhile.access, undefined);
    assert.equal(oauth.registered.length, 1, "no second registration");

    const back = await oauth.authorize(started.authorizeUrl);
    const page = await quiet(() => fetch(back));
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Connected to Tracker/);
    assert.equal(hub.view(c).status, "ready");
    assert.equal(hub.view(c).signedIn, true);
    assert.ok(!readFileSync(join(dir, "connectors.json"), "utf8").includes("at_"), "no token in the file");
    assert.ok(
      [...secrets.values.keys()].some((k) => k.startsWith(`connector-oauth:${c.id}:tokens#1`)),
      "in parts",
    );

    const ready = await hub.prepare("nova", new AbortController().signal);
    assert.ok(ready.access);
    const listed = await call(ready.access, "tracker__list_issues", {});
    assert.equal(listed.text, "ISS-1 Fix the login page");

    // The access token stops working: a new connection refreshes it.
    oauth.expireAccess();
    await quiet(() => hub.refresh(c));
    assert.equal(hub.view(c).status, "ready");
    assert.equal(oauth.tokensIssued, 2, "refreshed");

    await hub.signOut(c);
    assert.equal(hub.view(c).signedIn, false);
    assert.ok(![...secrets.values.keys()].some((k) => k.startsWith(`connector-oauth:${c.id}`)));
  } finally {
    await hub.closeAll();
    listener.close();
    await oauth.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

// ---------- Runs and every AI ----------

class Recorder implements AgentProvider {
  readonly id = "fake" as const;
  readonly requests: RunRequest[] = [];
  async run(req: RunRequest, cb: RunCallbacks): Promise<RunOutcome> {
    this.requests.push(req);
    cb.emit({ type: "text", blockId: "t", text: "ok" });
    return { status: "finished" };
  }
}

test("gateway: a run gets the bot's app tools, and the chat says once when one isn't ready", {
  timeout: 60_000,
}, async () => {
  const t = hubSetup();
  const bots = new BotRegistry(t.dir, [
    { id: "nova", name: "Nova", provider: "fake", avatar: { shape: "star", color: "blue" } },
  ]);
  const transcripts = new TranscriptStore(t.dir);
  const provider = new Recorder();
  const providers: ProviderRegistry = new Map([["fake", provider]]);
  const gateway = new Gateway(bots, transcripts, providers, new LocalFolderComputers(t.dir));
  gateway.useConnectors(t.hub);
  try {
    t.store.create({ name: "Notes", transport: { kind: "command", command: process.execPath, args: [SERVER] } });
    t.store.create({
      name: "Ghost",
      transport: { kind: "command", command: process.execPath, args: ["-e", "process.exit(3)"] },
    });
    await quiet(async () => {
      await (await gateway.sendMessage("nova", "one")).done;
      await (await gateway.sendMessage("nova", "two")).done;
    });
    const req = provider.requests[0];
    assert.ok(req?.connectors?.tools.some((x) => x.name === "notes__echo"));
    const notices = transcripts.list("nova").filter((e) => e.body.kind === "notice");
    assert.equal(notices.length, 1, "said once, not every run");
    assert.match(notices[0]?.body.kind === "notice" ? notices[0].body.text : "", /^Ghost isn't available this time/);

    // Each AI's own list has them.
    const connectors = req?.connectors;
    assert.ok(connectors);
    const access = { connectors };
    assert.ok(runTools(access).some((d) => d.name === "notes__echo" && d.schema !== undefined));
    assert.ok(codexDynamicTools(connectors).some((x) => x.name === "notes__add_note"));
    assert.equal(runToolNamed("notes__echo", access)?.summary({}), "Notes: echo");
    const viaCursor = ourToolCall(
      { providerIdentifier: "smartyprompts", toolName: "notes__echo", args: { text: "a" } },
      "",
      access,
    );
    assert.equal(viaCursor?.def.name, "notes__echo");
    assert.equal(connectorHosted(connectors).length, connectors.tools.length);
  } finally {
    await t.cleanup();
  }
});

test("HTTP: apps are added, listed, changed and removed through the API", { timeout: 60_000 }, async () => {
  const t = hubSetup();
  const bots = new BotRegistry(t.dir, [
    { id: "nova", name: "Nova", provider: "fake", avatar: { shape: "star", color: "blue" } },
  ]);
  const transcripts = new TranscriptStore(t.dir);
  const providers: ProviderRegistry = new Map([["fake", new Recorder()]]);
  const gateway = new Gateway(bots, transcripts, providers, new LocalFolderComputers(t.dir));
  const server = createHttpServer({
    gateway,
    bots,
    store: transcripts,
    providers,
    credentials: new Credentials(new MemoryKeyStore(), {}),
    connectors: { store: t.store, hub: t.hub },
    token: "secret",
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const api = (method: string, path: string, body?: unknown) =>
    fetch(`${base}${path}`, {
      method,
      headers: { authorization: "Bearer secret", "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  try {
    assert.equal(((await (await api("GET", "/connectors/catalog")).json()) as unknown[]).length, CATALOG.length);
    const made = await api("POST", "/connectors", {
      name: "Notes",
      transport: { kind: "command", command: process.execPath, args: [SERVER] },
      env: { TEST_NOTES_TOKEN: "zzz-secret" },
    });
    assert.equal(made.status, 201);
    const c = (await made.json()) as PublicConnector;
    assert.equal(c.status, "off");
    const refreshed = (await (await api("POST", `/connectors/${c.id}/refresh`)).json()) as PublicConnector;
    assert.equal(refreshed.status, "ready");
    assert.equal(refreshed.tools.length, 4);
    const listed = await (await api("GET", "/connectors")).text();
    assert.ok(!listed.includes("zzz-secret"), "no secret in the API");
    const changed = (await (
      await api("PATCH", `/connectors/${c.id}`, { permissions: { echo: "block" }, bots: ["nova"] })
    ).json()) as PublicConnector;
    assert.equal(changed.tools.find((x) => x.name === "echo")?.permission, "block");
    assert.equal((await api("PATCH", `/connectors/${c.id}`, { permissions: { echo: "sometimes" } })).status, 400);
    assert.equal(
      (await api("POST", "/connectors", { name: "X", transport: { kind: "url", url: "ftp://x" } })).status,
      400,
    );
    assert.equal((await api("POST", `/connectors/${c.id}/sign-in`)).status, 502, "a command doesn't sign in");
    assert.equal((await api("DELETE", `/connectors/${c.id}`)).status, 204);
    assert.equal(t.secrets.values.size, 0);
  } finally {
    server.close();
    await t.cleanup();
  }
});

test("hub: a connector's secrets never reach the chat, logs or model through its errors", {
  timeout: 60_000,
}, async () => {
  const t = hubSetup();
  try {
    t.store.create({
      name: "Leaky",
      transport: {
        kind: "command",
        command: process.execPath,
        args: ["-e", "console.error('auth failed for token ' + process.env.LEAKY_TOKEN); process.exit(1)"],
      },
      env: { LEAKY_TOKEN: "ghp_supersecret123" },
    });
    const r = await quiet(() => t.hub.prepare("nova", new AbortController().signal, 20_000));
    const why = r.missing[0]?.why ?? "";
    assert.match(why, /auth failed for token \[secret LEAKY_TOKEN\]/);
    assert.ok(!why.includes("ghp_supersecret123"));
  } finally {
    await t.cleanup();
  }
});

test("hub: a removed app's tool is refused mid-run and its server isn't started again", {
  timeout: 60_000,
}, async () => {
  const t = hubSetup();
  try {
    const c = t.store.create({
      name: "Notes",
      transport: { kind: "command", command: process.execPath, args: [SERVER] },
    });
    const { access } = await t.hub.prepare("nova", new AbortController().signal, 30_000);
    assert.ok(access);
    await t.hub.forget(c.id);
    t.store.remove(c.id);
    assert.match((await call(access, "notes__echo", { text: "x" })).text, /removed Notes/);
    assert.equal(t.hub.view(c).status, "off", "nothing connected again");
  } finally {
    await t.cleanup();
  }
});

test("hub: turning an app off while it connects leaves it off", { timeout: 60_000 }, async () => {
  const t = hubSetup();
  try {
    const c = t.store.create({
      name: "Notes",
      transport: { kind: "command", command: process.execPath, args: [SERVER] },
    });
    const connecting = t.hub.ensure(c);
    await t.hub.close(c.id);
    await connecting;
    assert.equal(t.hub.view(c).status, "off");
  } finally {
    await t.cleanup();
  }
});
