// The vault (#35): items in the secret store and a list file, using one from a bot after an approval card, the values
// in the run's commands only, and never in the model's requests, the transcript, the data folder or the log.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { LoopProvider } from "../src/agent/loop.ts";
import { SessionStore } from "../src/agent/sessions.ts";
import { defaultShell } from "../src/agent/shell.ts";
import { BotRegistry } from "../src/bots.ts";
import { LocalFolderComputers } from "../src/computer.ts";
import { botInstructions, Gateway } from "../src/gateway.ts";
import { HOSTED_TOOLS, offeredTools } from "../src/hosted-tools.ts";
import { createHttpServer } from "../src/http.ts";
import { Credentials, MemoryKeyStore } from "../src/keys.ts";
import { redactingHook } from "../src/providers/claude-cards.ts";
import { codexDynamicTools } from "../src/providers/codex.ts";
import { FakeProvider } from "../src/providers/fake.ts";
import type { ProviderRegistry } from "../src/providers/index.ts";
import { BotSecrets, MemorySecretStore, redact, secretNameProblem } from "../src/secrets.ts";
import { TranscriptStore } from "../src/transcript.ts";
import type { AgentProvider, ProviderId, RunRequest, VaultInput } from "../src/types.ts";
import { question, slugOf } from "../src/vault/access.ts";
import { brandOf, luhn, siteHost, VaultError, VaultStore } from "../src/vault/store.ts";
import { calls, ScriptedModel, says } from "./support/scripted-model.ts";

const PASSWORD = "correct-horse-battery-7731";
const NUMBER = "4242424242424242";
const CVC = "737";
const EMAIL = "pat@example.org";
const echo = (name: string) => (defaultShell().name === "PowerShell" ? `Write-Output $env:${name}` : `echo "$${name}"`);

const login = (extra: Partial<VaultInput> = {}): VaultInput => ({
  kind: "login",
  title: "GitHub",
  username: "pat",
  password: PASSWORD,
  sites: ["https://github.com/login"],
  ...extra,
});
const card = (extra: Partial<VaultInput> = {}): VaultInput => ({
  kind: "card",
  title: "",
  holder: "Pat Lee",
  number: "4242 4242 4242 4242",
  expMonth: 8,
  expYear: 2031,
  cvc: CVC,
  billing: { line1: "1 Main St", city: "Springfield", postalCode: "12345", country: "US" },
  ...extra,
});
const contact = (): VaultInput => ({ kind: "contact", title: "", name: "Pat Lee", email: EMAIL, phone: "555-0100" });

function allText(dir: string): { path: string; text: string }[] {
  const out: { path: string; text: string }[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...allText(path));
    else out.push({ path, text: readFileSync(path, "utf8") });
  }
  return out;
}

async function capturingLog<T>(fn: () => Promise<T>): Promise<{ result: T; lines: string[] }> {
  const lines: string[] = [];
  const saved = { log: console.log, warn: console.warn, error: console.error };
  const keep = (...args: unknown[]) =>
    lines.push(args.map((a) => (a instanceof Error ? a.stack : String(a))).join(" "));
  console.log = keep;
  console.warn = keep;
  console.error = keep;
  try {
    return { result: await fn(), lines };
  } finally {
    Object.assign(console, saved);
  }
}

/** A gateway whose bot Nova runs the built-in loop on a scripted model, with a vault. */
function setup(model: ScriptedModel, provider: ProviderId = "openai") {
  const dir = mkdtempSync(join(tmpdir(), "smarty-vault-"));
  const bots = new BotRegistry(dir, [
    { id: "nova", name: "Nova", provider, avatar: { shape: "star", color: "purple" } },
    { id: "pip", name: "Pip", provider: "fake", avatar: { shape: "circle", color: "amber" } },
  ]);
  const store = new TranscriptStore(dir);
  const keychain = new MemorySecretStore();
  const providers: ProviderRegistry = new Map<ProviderId, AgentProvider>([
    ["fake", new FakeProvider(1)],
    [provider, new LoopProvider({ id: provider, adapter: model, sessions: new SessionStore(dir) })],
  ]);
  const gateway = new Gateway(bots, store, providers, new LocalFolderComputers(dir), new BotSecrets(keychain));
  const vault = new VaultStore(dir, keychain);
  gateway.useVault(vault);
  return {
    dir,
    bots,
    store,
    gateway,
    vault,
    keychain,
    cleanup: () => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
  };
}

/** Approves every pending approval card until the run ends; returns the cards' summaries. */
async function approveAll(t: ReturnType<typeof setup>, done: Promise<void>, allow = true): Promise<string[]> {
  const seen: string[] = [];
  let over = false;
  void done.then(() => {
    over = true;
  });
  while (!over) {
    const card = t.store.list("nova").find((e) => e.body.kind === "approval" && e.body.state === "pending");
    if (card && card.body.kind === "approval") {
      seen.push(`${card.body.tool}: ${card.body.summary}`);
      const isVault = card.body.tool === "use_vault_item";
      t.gateway.answerApproval(
        "nova",
        card.id,
        allow || !isVault ? { allow: true } : { allow: false, reason: "Not today." },
      );
    }
    await new Promise((r) => setTimeout(r, 5));
  }
  await done;
  return seen;
}

/** Every tool result the model was sent, once each, in order. */
function toolResults(model: ScriptedModel): string[] {
  const seen = new Map<string, string>();
  for (const m of model.requests.flatMap((r) => r.messages)) {
    if (m.role === "tool" && !seen.has(m.toolCallId)) seen.set(m.toolCallId, m.output);
  }
  return [...seen.values()];
}

// ---------- the store

test("vault store: secret fields go to the secret store, and the file holds only the list", () => {
  const dir = mkdtempSync(join(tmpdir(), "smarty-vault-store-"));
  try {
    const keychain = new MemorySecretStore();
    const vault = new VaultStore(dir, keychain);
    const l = vault.create(login({ notes: "recovery codes in the drawer" }));
    const c = vault.create(card());
    const p = vault.create(contact());
    assert.deepEqual(l.sites, ["github.com"], "a URL is kept as its host");
    assert.equal(c.title, "Visa ending 4242", "a card without a name is named for its brand and digits");
    assert.deepEqual([c.brand, c.last4, c.expMonth, c.expYear], ["Visa", "4242", 8, 2031]);
    assert.equal(p.title, "Pat Lee");
    const file = readFileSync(join(dir, "vault.json"), "utf8");
    // The code as a JSON value: three digits on their own turn up in random ids.
    for (const secret of [PASSWORD, NUMBER, `"${CVC}"`, EMAIL, "555-0100", "1 Main St", "recovery codes"]) {
      assert.ok(!file.includes(secret), `vault.json holds ${secret}`);
    }
    assert.equal(vault.secretsOf(l.id).password, PASSWORD);
    assert.equal(vault.secretsOf(c.id).number, NUMBER, "spaces are dropped");
    assert.deepEqual(vault.details(p.id), { email: EMAIL, phone: "555-0100" });
    assert.ok(!("password" in vault.details(l.id)) && !("number" in vault.details(c.id)), "details hold no secret");
    // A fresh store reads the same list back.
    assert.deepEqual(
      new VaultStore(dir, keychain).list().map((i) => i.title),
      ["GitHub", "Pat Lee", "Visa ending 4242"],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("vault store: card checks, sites, edits that keep secrets, removal and grants", () => {
  const dir = mkdtempSync(join(tmpdir(), "smarty-vault-store-"));
  try {
    const keychain = new MemorySecretStore();
    const vault = new VaultStore(dir, keychain);
    vault.now = () => new Date(2026, 11, 1);
    assert.equal(luhn(NUMBER), true);
    assert.equal(luhn("4242424242424241"), false);
    assert.equal(brandOf("5555555555554444"), "Mastercard");
    assert.equal(brandOf("378282246310005"), "American Express");
    assert.throws(() => vault.create(card({ number: "4242424242424241" })), /doesn't look right/);
    assert.throws(() => vault.create(card({ expMonth: 11, expYear: 2026 })), /expired/);
    assert.doesNotThrow(() => vault.create(card({ expMonth: 12, expYear: 26 })), "this month still works");
    assert.throws(() => vault.create(card({ cvc: "12" })), /3 or 4 digits/);
    assert.throws(() => vault.create(card({ grants: ["nova"] })), /every time/);
    assert.throws(() => vault.create(login({ password: "" })), /password/);
    assert.throws(() => vault.create(login({ sites: ["not a site"] })), /isn't a web address/);
    assert.throws(() => vault.create({ kind: "contact", title: "Empty" }), /at least/);
    const long = vault.create({ kind: "contact", title: "", name: "N".repeat(80) });
    assert.equal(long.title.length, 60, "a long name is cut to make the title");
    // A card that has since expired can still be renamed.
    const old = vault.create(card({ expMonth: 12, expYear: 2026 }));
    vault.now = () => new Date(2027, 5, 1);
    assert.equal(vault.update(old.id, card({ title: "Old card", expMonth: 12, expYear: 2026 })).title, "Old card");
    assert.throws(() => vault.update(old.id, card({ expMonth: 1, expYear: 2027 })), /expired/);
    vault.now = () => new Date(2026, 11, 1);
    assert.equal(siteHost("WWW.Example.com/path"), "example.com");
    assert.equal(siteHost("localhost"), undefined);

    const l = vault.create(login({ grants: ["nova", "pip"] }));
    const edited = vault.update(l.id, login({ title: "GitHub work", password: undefined, grants: ["nova", "pip"] }));
    assert.equal(edited.title, "GitHub work");
    assert.equal(vault.secretsOf(l.id).password, PASSWORD, "a missing password keeps the saved one");
    assert.throws(() => vault.update(l.id, card()), /kind/);
    vault.removeBot("pip");
    assert.deepEqual(vault.get(l.id)?.grants, ["nova"], "a deleted bot loses its grants");

    // A keychain that can't save changes nothing.
    keychain.unavailable = true;
    const before = readFileSync(join(dir, "vault.json"), "utf8");
    assert.throws(() => vault.create(login({ title: "Other" })));
    assert.throws(() => vault.update(l.id, login({ password: "new-password-1" })));
    assert.equal(readFileSync(join(dir, "vault.json"), "utf8"), before);
    assert.equal(vault.secretsOf(l.id).password, PASSWORD);
    keychain.unavailable = false;

    vault.remove(l.id);
    assert.equal(vault.get(l.id), undefined);
    assert.ok(![...keychain.values.keys()].some((k) => k.startsWith(`vault:${l.id}`)), "its secrets went too");
    assert.throws(() => vault.remove(l.id), VaultError);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("redact: VAULT_ values are cut from 3 characters, and bots can't name a secret VAULT_", () => {
  assert.equal(redact("code 737 ok", { VAULT_VISA_CVC: "737" }), "code [secret VAULT_VISA_CVC] ok");
  assert.equal(redact("pin 737", { PIN: "737" }), "pin 737", "other short values are left alone");
  assert.equal(
    redact("2029 4202 x202 202.", { VAULT_V_CVC: "202" }),
    "2029 4202 x202 [secret VAULT_V_CVC].",
    "a short value is cut only where it stands alone",
  );
  assert.match(secretNameProblem("VAULT_X") ?? "", /reserved/);
  assert.equal(slugOf("GitHub"), "GITHUB");
  assert.equal(slugOf("Work e-mail (main)"), "WORK_E_MAIL_MAIN");
  assert.equal(slugOf("123"), "I123");
  assert.equal(slugOf("✨"), "ITEM");
});

// ---------- using an item

test("vault: an approved login's password reaches the bot's commands in the same run, and the model, transcript, files and log see only its name", async () => {
  const model = new ScriptedModel([
    calls([{ id: "c0", name: "list_vault", input: {} }]),
    calls([{ id: "c1", name: "use_vault_item", input: { item: "GitHub", site: "github.com", reason: "To sign in" } }]),
    calls([{ id: "c2", name: "shell", input: { command: echo("VAULT_GITHUB_PASSWORD") } }]),
    says("Signed in."),
    // The next run: the grant is over.
    calls([{ id: "c3", name: "shell", input: { command: echo("VAULT_GITHUB_PASSWORD") } }]),
    says("Done."),
  ]);
  const t = setup(model);
  try {
    t.vault.create(login());
    const { result: cards, lines } = await capturingLog(async () => {
      const run = await t.gateway.sendMessage("nova", "Sign in to GitHub");
      const seen = await approveAll(t, run.done);
      const next = await t.gateway.sendMessage("nova", "Again");
      await approveAll(t, next.done);
      return seen;
    });
    assert.ok(model.requests[0]?.tools.some((x) => x.name === "use_vault_item"));
    assert.match(model.requests[0]?.system ?? "", /use_vault_item/, "the instructions mention the vault");
    const vaultCard = cards.find((c) => c.startsWith("use_vault_item"));
    assert.match(vaultCard ?? "", /Use your login "GitHub" \(pat\) on github\.com\? To sign in/);
    const results = toolResults(model);
    assert.match(results[0] ?? "", /"GitHub" \(id .+\): login for pat on github\.com/);
    const ref = defaultShell().name === "PowerShell" ? "$env:VAULT_GITHUB_PASSWORD" : "$VAULT_GITHUB_PASSWORD";
    assert.ok((results[1] ?? "").includes(`${ref} in the commands you run`), "written for this computer's shell");
    assert.match(results[1] ?? "", /Username: pat/);
    assert.match(results[2] ?? "", /\[secret VAULT_GITHUB_PASSWORD\]/, "the command had the password");
    assert.ok(!(results[3] ?? "").includes("[secret"), "the next run's command doesn't have it");
    assert.ok(!JSON.stringify(model.requests).includes(PASSWORD), "no model request holds the password");
    for (const file of allText(t.dir)) assert.ok(!file.text.includes(PASSWORD), `${file.path} holds the password`);
    for (const line of lines) assert.ok(!line.includes(PASSWORD), `the log holds the password: ${line}`);
  } finally {
    t.cleanup();
  }
});

test("vault: a card asks every time and gives its number and code to commands only; a granted login doesn't ask", async () => {
  const use = (id: string, item: string, site = "shop.example.com") => ({
    id,
    name: "use_vault_item",
    input: { item, site, reason: "To pay" },
  });
  const model = new ScriptedModel([
    calls([
      use("c1", "Visa ending 4242"),
      use("c2", "Visa ending 4242"),
      use("c3", "GitHub", "github.com"),
      use("c5", "GitHub", "evil.example"),
    ]),
    calls([
      {
        id: "c4",
        name: "shell",
        input: { command: `${echo("VAULT_VISA_ENDING_4242_NUMBER")}; ${echo("VAULT_VISA_ENDING_4242_CVC")}` },
      },
    ]),
    says("Paid."),
  ]);
  const t = setup(model);
  try {
    t.vault.create(card());
    t.vault.create(login({ grants: ["nova"] }));
    const run = await t.gateway.sendMessage("nova", "Buy it");
    const cards = await approveAll(t, run.done);
    const vaultCards = cards.filter((c) => c.startsWith("use_vault_item"));
    assert.equal(vaultCards.length, 3, "the card asked twice, the granted login only off its saved sites");
    assert.match(vaultCards[0] ?? "", /Use your Visa ending 4242 on shop\.example\.com\?/);
    assert.match(vaultCards[2] ?? "", /on evil\.example \(not one of its saved sites\)\?/);
    const results = toolResults(model);
    assert.match(results[0] ?? "", /Billing address: 1 Main St, Springfield, 12345, US/);
    assert.match(results[0] ?? "", /Expires 08\/31/);
    assert.match(results[4] ?? "", /\[secret VAULT_VISA_ENDING_4242_NUMBER\]/);
    assert.match(results[4] ?? "", /\[secret VAULT_VISA_ENDING_4242_CVC\]/);
    const sent = JSON.stringify(model.requests);
    assert.ok(!sent.includes(NUMBER) && !sent.includes(`"${CVC}"`), "the model never had the number or code");
  } finally {
    t.cleanup();
  }
});

test("vault: a short security code isn't given away by cutting it out of the card's own numbers", async () => {
  const model = new ScriptedModel([
    calls([{ id: "c1", name: "use_vault_item", input: { item: "Visa ending 4242", site: "a.example", reason: "x" } }]),
    calls([{ id: "c2", name: "shell", input: { command: `${echo("VAULT_VISA_ENDING_4242_CVC")}; echo 2029` } }]),
    says("OK."),
  ]);
  const t = setup(model);
  try {
    t.vault.create(
      card({
        cvc: "202",
        expYear: 2029,
        billing: { line1: "202 Main St", city: "Springfield", postalCode: "12345", country: "US" },
      }),
    );
    const run = await t.gateway.sendMessage("nova", "Pay");
    await approveAll(t, run.done);
    const results = toolResults(model);
    assert.match(results[0] ?? "", /year 2029/);
    assert.match(results[0] ?? "", /Billing address: 202 Main St/, "the vault's own answer is left whole");
    assert.match(results[1] ?? "", /\[secret VAULT_VISA_ENDING_4242_CVC\]/);
    assert.match(results[1] ?? "", /2029/, "a longer number holding the code is left alone");
  } finally {
    t.cleanup();
  }
});

test("vault: a denied use, an unknown item or a missing site gives nothing", async () => {
  const model = new ScriptedModel([
    calls([
      { id: "c1", name: "use_vault_item", input: { item: "GitHub", site: "github.com", reason: "x" } },
      { id: "c2", name: "use_vault_item", input: { item: "Nope", site: "github.com", reason: "x" } },
      { id: "c3", name: "use_vault_item", input: { item: "GitHub", reason: "x" } },
      { id: "c4", name: "use_vault_item", input: { item: "Pat Lee", reason: "To fill the form" } },
    ]),
    calls([{ id: "c5", name: "shell", input: { command: echo("VAULT_GITHUB_PASSWORD") } }]),
    says("OK."),
  ]);
  const t = setup(model);
  try {
    t.vault.create(login());
    t.vault.create(contact());
    const run = await t.gateway.sendMessage("nova", "Try");
    await approveAll(t, run.done, false);
    const results = toolResults(model);
    assert.match(results[0] ?? "", /said no: Not today\. Nothing from the vault was shared/);
    assert.match(results[1] ?? "", /no vault item "Nope".*list_vault/);
    assert.match(results[2] ?? "", /which site/);
    assert.match(results[3] ?? "", /said no/, "contact info asks too");
    assert.ok(!(results[4] ?? "").includes("[secret"), "nothing reached the command");
  } finally {
    t.cleanup();
  }
});

test("vault: Codex and Cursor runs aren't given the vault; loop and Claude runs are", async () => {
  assert.ok(!HOSTED_TOOLS.some((d) => d.name.includes("vault")), "Codex declares every hosted tool");
  assert.ok(!JSON.stringify(codexDynamicTools()).includes("vault"));
  assert.ok(offeredTools({}).every((d) => !d.name.includes("vault")));
  assert.match(
    botInstructions(
      { id: "x", name: "X", provider: "fake", avatar: { shape: "star", color: "purple" } },
      { vault: true },
    ),
    /use_vault_item/,
  );
  for (const id of ["codex", "cursor", "claude"] as const) {
    const dir = mkdtempSync(join(tmpdir(), "smarty-vault-p-"));
    try {
      let seen: RunRequest | undefined;
      const recorder: AgentProvider = {
        id,
        run: async (req) => {
          seen = req;
          return { status: "finished" };
        },
      };
      const bots = new BotRegistry(dir, [
        { id: "nova", name: "Nova", provider: id, avatar: { shape: "star", color: "purple" } },
      ]);
      const gateway = new Gateway(
        bots,
        new TranscriptStore(dir),
        new Map([[id, recorder]]),
        new LocalFolderComputers(dir),
      );
      gateway.useVault(new VaultStore(dir, new MemorySecretStore()));
      await (await gateway.sendMessage("nova", "hi")).done;
      assert.equal(seen?.vault !== undefined, id === "claude", id);
      assert.equal(/use_vault_item/.test(seen?.instructions ?? ""), id === "claude", id);
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }
});

test("vault: deleting a bot drops its grants", async () => {
  const t = setup(new ScriptedModel([]));
  try {
    const l = t.vault.create(login({ grants: ["pip", "nova"] }));
    await t.gateway.deleteBot("pip");
    assert.deepEqual(t.vault.get(l.id)?.grants, ["nova"]);
  } finally {
    t.cleanup();
  }
});

test("vault approval text: the question, then the reason and what the bot gets", () => {
  const item = {
    id: "1",
    kind: "login" as const,
    title: "GitHub",
    createdAt: 0,
    updatedAt: 0,
    grants: [],
    username: "pat",
    sites: ["github.com"],
  };
  assert.deepEqual(question(item, "gitlab.com", "  To sign in "), {
    prompt: 'Use your login "GitHub" (pat) on gitlab.com (not one of its saved sites)?',
    detail: "To sign in The bot's commands get the password; the AI never sees it.",
  });
  assert.match(question(item, "github.com", "x", { notes: true }).detail, /it does see the login's notes/);
});

test("claude: the redacting hook leaves the vault's own answer whole, and cuts its values everywhere else", async () => {
  const hook = redactingHook(() => ({ VAULT_V_CVC: "202", TOKEN: "abcd1234" }));
  const answer = "Expires 08/29. Billing address: 202 Main St. abcd1234";
  const own = await hook({
    hook_event_name: "PostToolUse",
    tool_name: "mcp__smarty__use_vault_item",
    tool_response: answer,
  });
  assert.equal(
    (own as { hookSpecificOutput?: { updatedToolOutput?: unknown } }).hookSpecificOutput?.updatedToolOutput,
    "Expires 08/29. Billing address: 202 Main St. [secret TOKEN]",
    "bot secrets are still cut from it",
  );
  const other = await hook({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_response: "code 202" });
  assert.equal(
    (other as { hookSpecificOutput?: { updatedToolOutput?: unknown } }).hookSpecificOutput?.updatedToolOutput,
    "code [secret VAULT_V_CVC]",
  );
});

// ---------- HTTP

test("vault http: routes, and no answer or error holds a secret", async () => {
  const t = setup(new ScriptedModel([]));
  const server = createHttpServer({
    gateway: t.gateway,
    bots: t.bots,
    store: t.store,
    providers: new Map(),
    credentials: new Credentials(new MemoryKeyStore(), {}),
    vault: t.vault,
    token: "secret",
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { authorization: "Bearer secret", "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    // The code as a JSON value: three digits on their own turn up in random item ids.
    for (const secret of [PASSWORD, NUMBER, `"${CVC}"`]) {
      assert.ok(!text.includes(secret), `${method} ${path} sent ${secret}`);
    }
    return { status: res.status, json: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
  };
  try {
    const made = await call("POST", "/vault", login());
    assert.equal(made.status, 201);
    const id = String(made.json.id);
    assert.equal((await call("POST", "/vault", card())).status, 201);
    const list = (await call("GET", "/vault")).json as unknown as { title: string }[];
    assert.deepEqual(
      list.map((i) => i.title),
      ["GitHub", "Visa ending 4242"],
    );
    const one = await call("GET", `/vault/${id}`);
    assert.equal((one.json.item as { username: string }).username, "pat");
    assert.deepEqual(one.json.details, {});
    const bad = await call("POST", "/vault", card({ number: "4242424242424241" }));
    assert.equal(bad.status, 400);
    assert.match(String(bad.json.error), /doesn't look right/);
    assert.equal((await call("POST", "/vault", { kind: "boat", title: "x" })).status, 400);
    assert.equal((await call("POST", "/vault", { ...login(), sites: "github.com" })).status, 400);
    const edited = await call("PUT", `/vault/${id}`, login({ title: "GitHub 2", password: undefined }));
    assert.equal(edited.json.title, "GitHub 2");
    assert.equal(t.vault.secretsOf(id).password, PASSWORD);
    assert.equal((await call("DELETE", `/vault/${id}`)).status, 204);
    assert.equal((await call("GET", `/vault/${id}`)).status, 404);
    t.keychain.unavailable = true;
    assert.equal((await call("POST", "/vault", login({ title: "Locked" }))).status, 503);
  } finally {
    server.closeAllConnections();
    server.close();
    t.cleanup();
  }
});
