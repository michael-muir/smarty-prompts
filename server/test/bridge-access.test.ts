// Bridge allow lists and access (#319): the people filter, claims, owner-only changes, the share switch, runs as
// the sender, and tokens kept out of everything the bot or a person sees. Offline, against the fake app.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BridgeManager, type BridgeSink, type Delivery } from "../src/bridges/manager.ts";
import { bridgeRoute } from "../src/bridges/routes.ts";
import { gatewaySink, NO_ACCESS } from "../src/bridges/sink.ts";
import { BridgeStore } from "../src/bridges/store.ts";
import { MemorySecretStore } from "../src/secrets.ts";
import type { Bridge, BridgeEvent } from "../src/types.ts";
import { FAKE_TOKEN, FakeApp } from "./fakes/bridge.ts";

async function waitFor(check: () => boolean, what: string, ms = 2000): Promise<void> {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 2));
  }
}

function setup(over: { sink?: BridgeSink; members?: Set<string> } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "bridge-access-"));
  const store = new BridgeStore(dir, new MemorySecretStore());
  const app = new FakeApp();
  const delivered: Delivery[] = [];
  const inputs: BridgeEvent[] = [];
  const sink: BridgeSink = over.sink ?? {
    visibleBots: () => [{ id: "nova", name: "Nova" }],
    message: async (d) => {
      delivered.push(d);
    },
    input: async (_b, e) => {
      inputs.push(e);
    },
  };
  const members = over.members;
  const manager = new BridgeManager({
    store,
    factories: [app.factory("telegram")],
    sink,
    backoff: { minMs: 5, maxMs: 40, random: () => 0 },
    ...(members ? { isMember: (id: string) => members.has(id) } : {}),
  });
  const cleanup = async () => {
    await manager.stopAll();
    rmSync(dir, { recursive: true, force: true });
  };
  return { dir, store, app, manager, delivered, inputs, cleanup };
}

async function addLinked(s: ReturnType<typeof setup>, allow: string[], ownerId: string | null = "acct-owner") {
  const opened = s.app.nextConnection();
  const bridge = await s.manager.add(
    { kind: "telegram", name: "Team chat", secrets: { botToken: FAKE_TOKEN }, allow },
    ownerId,
    new AbortController().signal,
  );
  s.store.link(bridge.id, { chatId: "chat-1", botId: "nova" });
  const conn = await opened;
  conn.emit({ kind: "ready" });
  return { bridge, conn };
}

const msg = (id: string, userId: string, text = "hello"): BridgeEvent => ({
  kind: "message",
  id,
  chatId: "chat-1",
  userId,
  text,
  at: 0,
});

test("an empty allow list ignores everyone; messages, presses and edits from others are dropped and counted", async () => {
  const s = setup();
  try {
    const { bridge, conn } = await addLinked(s, []);
    conn.emit(msg("1", "u1"));
    conn.emit({ kind: "button", id: "b1", chatId: "chat-1", userId: "u1", payload: "x", at: 0 });
    conn.emit({ kind: "edit", id: "e1", messageId: "1", chatId: "chat-1", userId: "u1", text: "x", at: 0 });
    conn.emit({ kind: "delete", id: "d1", messageId: "1", chatId: "chat-1", at: 0 });
    await waitFor(() => s.manager.status(bridge.id).dropped === 4, "the drops");
    s.store.update(bridge.id, { allow: ["u1"] });
    conn.emit(msg("2", "u1"));
    conn.emit({ kind: "edit", id: "e2", messageId: "2", chatId: "chat-1", userId: "u2", text: "x", at: 0 });
    await waitFor(() => s.delivered.length === 1, "the allowed message");
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(s.inputs.length, 0, "nothing from people not on the list reaches the sink");
    assert.equal(s.manager.status(bridge.id).dropped, 5);
  } finally {
    await s.cleanup();
  }
});

test("runs use the sender's own account when they claimed their id, else the owner's; a claim by someone gone drops", async () => {
  const members = new Set(["acct-owner", "acct-ann"]);
  const s = setup({ members });
  try {
    const { bridge, conn } = await addLinked(s, ["u-ann", "u-bob", "u-cat"]);
    s.store.claim(bridge.id, "u-ann", "acct-ann");
    s.store.claim(bridge.id, "u-cat", "acct-cat");
    conn.emit(msg("1", "u-ann"));
    conn.emit(msg("2", "u-bob"));
    conn.emit(msg("3", "u-cat"));
    await waitFor(() => s.delivered.length === 2, "two deliveries");
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(
      s.delivered.map((d) => [d.event.userId, d.authorId]),
      [
        ["u-ann", "acct-ann"],
        ["u-bob", "acct-owner"],
      ],
    );
    assert.equal(s.manager.status(bridge.id).dropped, 1, "acct-cat isn't on the team");
    // Off the allow list, off the claims.
    const after = s.store.update(bridge.id, { allow: ["u-bob"] });
    assert.equal(after.people, undefined);
  } finally {
    await s.cleanup();
  }
});

test("the sink starts the run as the sender, and refuses a bot the sender can't see", async () => {
  const runs: { botId: string; authorId: string | undefined }[] = [];
  const sink = gatewaySink({
    bots: () => [{ id: "nova", name: "Nova" }],
    seesBot: (personId, botId) => personId === "acct-owner" || (personId === "acct-ann" && botId === "nova-x"),
    sendMessage: async (botId, _text, _threadId, authorId) => {
      runs.push({ botId, authorId });
      return { runId: "r1", done: Promise.resolve() };
    },
    subscribe: () => () => undefined,
  });
  const s = setup({ sink });
  try {
    const { bridge, conn } = await addLinked(s, ["u-ann", "u-bob"]);
    s.store.claim(bridge.id, "u-ann", "acct-ann");
    conn.emit(msg("1", "u-bob"));
    conn.emit(msg("2", "u-ann"));
    const refused = () => s.app.sent.some((m) => m.message.text === NO_ACCESS);
    await waitFor(() => runs.length === 1 && refused(), "one run and one refusal");
    assert.deepEqual(runs, [{ botId: "nova", authorId: "acct-owner" }]);
  } finally {
    await s.cleanup();
  }
});

test("routes: only the owner changes or shares a bridge; members claim only their own allowed id", async () => {
  const s = setup();
  const owner = { kind: "person", id: "acct-owner", role: "member" } as const;
  const ann = { kind: "person", id: "acct-ann", role: "admin" } as const;
  const bob = { kind: "person", id: "acct-bob", role: "member" } as const;
  const as = (person: typeof owner | typeof ann | typeof bob) => ({ person, ownerId: person.id, seesBot: () => true });
  const signal = new AbortController().signal;
  const call = (p: typeof owner | typeof ann | typeof bob, method: string, rest: string[], body: unknown = {}) =>
    bridgeRoute(s.manager, s.store, as(p), method, rest, body, signal);
  try {
    const { bridge } = await addLinked(s, ["u-ann", "u-bob"]);
    const id = bridge.id;
    assert.equal(((await call(ann, "GET", [])).body as Bridge[]).length, 0, "private until shared");
    assert.equal((await call(owner, "PATCH", [id], { visibility: "everyone" })).status, 400);
    const shared = await call(owner, "PATCH", [id], { visibility: "team" });
    assert.equal((shared.body as Bridge).visibility, "team");
    // Shared: the team sees it, but even an admin can't change it.
    assert.equal(((await call(ann, "GET", [])).body as Bridge[]).length, 1);
    assert.equal((await call(ann, "PATCH", [id], { name: "Mine" })).status, 403);
    assert.equal((await call(ann, "PUT", [id, "links", "c9"], { botId: "nova" })).status, 403);
    assert.equal((await call(ann, "POST", [id, "check"])).status, 403);
    // Claims: your own id, once on the allow list, and not someone else's.
    assert.equal((await call(ann, "PUT", [id, "people", "u-zed"])).status, 400);
    const claimed = await call(ann, "PUT", [id, "people", "u-ann"]);
    assert.deepEqual((claimed.body as Bridge).people, { "u-ann": "acct-ann" });
    assert.equal((await call(bob, "PUT", [id, "people", "u-ann"])).status, 409);
    assert.equal((await call(bob, "DELETE", [id, "people", "u-ann"])).status, 403);
    const local = await bridgeRoute(
      s.manager,
      s.store,
      { person: { kind: "local" }, ownerId: null, seesBot: () => true },
      "PUT",
      [id, "people", "u-bob"],
      {},
      signal,
    );
    assert.equal(local.status, 400);
    assert.equal(((await call(owner, "DELETE", [id, "people", "u-ann"])).body as Bridge).people, undefined);
  } finally {
    await s.cleanup();
  }
});

test("tokens stay in the secret store: none in the file, route answers, the model's message or the logs", async () => {
  const sentText: string[] = [];
  const logged: string[] = [];
  const keep = { error: console.error, warn: console.warn, log: console.log };
  const capture = (...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  };
  console.error = capture;
  console.warn = capture;
  console.log = capture;
  const sink = gatewaySink({
    bots: () => [{ id: "nova", name: "Nova" }],
    seesBot: () => true,
    sendMessage: async (_botId, text) => {
      sentText.push(text);
      throw new Error("model exploded");
    },
    subscribe: () => () => undefined,
  });
  const s = setup({ sink });
  try {
    const { bridge, conn } = await addLinked(s, ["u1"]);
    conn.emit(msg("1", "u1"));
    await waitFor(() => s.app.sent.length === 1, "the short reply");
    // A connection failure that quotes the token is logged and shown redacted.
    const again = s.app.nextConnection();
    conn.end(new Error(`401 for token ${FAKE_TOKEN}`));
    await again;
    const listed = await bridgeRoute(
      s.manager,
      s.store,
      { person: { kind: "local" }, ownerId: null, seesBot: () => true },
      "GET",
      [],
      {},
      new AbortController().signal,
    );
    const everything = [
      readFileSync(join(s.dir, "bridges.json"), "utf8"),
      JSON.stringify(listed.body),
      JSON.stringify(s.manager.view(bridge)),
      ...sentText,
      ...logged,
      ...s.app.sent.map((m) => m.message.text),
    ].join("\n");
    assert.ok(
      logged.some((l) => l.includes("[redacted]")),
      "the failure was logged",
    );
    assert.ok(!everything.includes(FAKE_TOKEN));
  } finally {
    Object.assign(console, keep);
    await s.cleanup();
  }
});
