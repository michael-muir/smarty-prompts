// Bridge core (#318): store, links and mentions, dedupe, allow list, reconnect with backoff, retry-after, abort and
// the /bridges routes, against a fake app. Offline.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BridgeAuthError, BridgeError } from "../src/bridges/adapter.ts";
import { Backoff, sleep } from "../src/bridges/backoff.ts";
import { DEDUPE_TTL_MS, Dedupe } from "../src/bridges/dedupe.ts";
import { route } from "../src/bridges/links.ts";
import {
  BridgeManager,
  type BridgeSink,
  type Delivery,
  MAX_RECENT_CHATS,
  NOT_LINKED,
  redact,
} from "../src/bridges/manager.ts";
import { bridgeRoute, readNewBridge } from "../src/bridges/routes.ts";
import { BridgeStore } from "../src/bridges/store.ts";
import { MemorySecretStore } from "../src/secrets.ts";
import type { Bridge, BridgeEvent, PublicBridge } from "../src/types.ts";
import { FAKE_TOKEN, FakeApp, rateLimited } from "./fakes/bridge.ts";

const BOTS = [
  { id: "nova", name: "Nova" },
  { id: "sage", name: "Sage" },
];

async function waitFor(check: () => boolean, what: string, ms = 2000): Promise<void> {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 2));
  }
}

function setup(over: { visible?: typeof BOTS; minMs?: number; maxMs?: number; now?: () => number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "bridges-"));
  const secrets = new MemorySecretStore();
  const store = new BridgeStore(dir, secrets);
  const app = new FakeApp();
  const delivered: Delivery[] = [];
  const inputs: BridgeEvent[] = [];
  const sink: BridgeSink = {
    visibleBots: () => over.visible ?? BOTS,
    message: async (d) => {
      delivered.push(d);
    },
    input: async (_b, e) => {
      inputs.push(e);
    },
  };
  const manager = new BridgeManager({
    store,
    factories: [app.factory("telegram")],
    sink,
    backoff: { minMs: over.minMs ?? 5, maxMs: over.maxMs ?? 40, random: () => 0 },
    ...(over.now ? { now: over.now } : {}),
  });
  const cleanup = async () => {
    await manager.stopAll();
    rmSync(dir, { recursive: true, force: true });
  };
  return { dir, secrets, store, app, manager, delivered, inputs, cleanup };
}

const msg = (id: string, over: Partial<Extract<BridgeEvent, { kind: "message" }>> = {}): BridgeEvent => ({
  kind: "message",
  id,
  chatId: "chat-1",
  userId: "u-allowed",
  text: "hello",
  at: 0,
  ...over,
});

/** Adds a bridge with one allowed person and chat-1 linked to Nova; resolves with its first open connection. */
async function addLinked(s: ReturnType<typeof setup>) {
  const opened = s.app.nextConnection();
  const bridge = await s.manager.add(
    { kind: "telegram", name: "Team chat", secrets: { botToken: FAKE_TOKEN }, allow: ["u-allowed"] },
    null,
    new AbortController().signal,
  );
  s.store.link(bridge.id, { chatId: "chat-1", botId: "nova" });
  const conn = await opened;
  conn.emit({ kind: "ready" });
  return { bridge, conn };
}

// --- backoff and dedupe ---

test("backoff doubles from 1 s to 60 s with jitter, honours retry-after, and resets", () => {
  const low = new Backoff({ random: () => 0 });
  const steps = Array.from({ length: 9 }, () => low.next());
  // Half of each step is fixed, half random: with random 0, half the step.
  assert.deepEqual(steps, [500, 1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
  const high = new Backoff({ random: () => 0.999999 });
  const top = Array.from({ length: 8 }, () => high.next());
  assert.equal(top[0], 1000);
  assert.equal(top[7], 60000);
  assert.ok(top.every((d) => d <= 60000));
  assert.equal(new Backoff({ random: () => 0 }).next(90_000), 90_000, "retry-after beyond the cap is honoured");
  low.reset();
  assert.equal(low.next(), 500);
});

test("sleep stops at once when its signal fires", async () => {
  const c = new AbortController();
  const started = Date.now();
  const p = sleep(60_000, c.signal);
  c.abort(new Error("stop"));
  await assert.rejects(p, /stop/);
  assert.ok(Date.now() - started < 1000);
});

test("dedupe drops a repeat for 24 h, then forgets it", () => {
  let now = 0;
  const d = new Dedupe({ now: () => now });
  assert.equal(d.first("message:c:1"), true);
  assert.equal(d.first("message:c:1"), false);
  now = DEDUPE_TTL_MS - 1;
  assert.equal(d.first("message:c:1"), false);
  now = DEDUPE_TTL_MS + 1;
  assert.equal(d.first("message:c:1"), true);
  const small = new Dedupe({ max: 2 });
  small.first("a");
  small.first("b");
  small.first("c");
  assert.equal(small.size, 2);
});

// --- links ---

test("a linked chat routes to its bot; @mentions of other visible bots route as in group chats", () => {
  const bridge = {
    links: [{ chatId: "c1", botId: "nova", threadId: "t1", linkedAt: 0 }],
  } as unknown as Bridge;
  assert.deepEqual(route(bridge, "c2", "hi", BOTS), { kind: "unlinked" });
  const plain = route(bridge, "c1", "hi there", BOTS);
  assert.equal(plain.kind, "bots");
  assert.deepEqual(plain.kind === "bots" ? plain.targets : [], [{ botId: "nova", threadId: "t1" }]);
  const both = route(bridge, "c1", "@Sage and @nova, thoughts?", BOTS);
  assert.deepEqual(both.kind === "bots" ? both.targets : [], [{ botId: "sage" }, { botId: "nova", threadId: "t1" }]);
  // A bot the bridge's owner can't see is plain text.
  const hidden = route(bridge, "c1", "@Sage hi", [{ id: "nova", name: "Nova" }]);
  assert.deepEqual(hidden.kind === "bots" ? hidden.targets : [], [{ botId: "nova", threadId: "t1" }]);
  // An email address isn't a mention.
  const email = route(bridge, "c1", "mail me@sage.dev", BOTS);
  assert.deepEqual(email.kind === "bots" ? email.targets.map((t) => t.botId) : [], ["nova"]);
});

// --- store ---

test("the store keeps tokens in the secret store, never in the file, and removes them with the bridge", () => {
  const dir = mkdtempSync(join(tmpdir(), "bridges-"));
  try {
    const secrets = new MemorySecretStore();
    const store = new BridgeStore(dir, secrets);
    const b = store.create(
      { kind: "slack", name: " Ops ", secrets: { botToken: "xoxb-1234", appToken: "xapp-5678" }, allow: ["U1", "U1"] },
      "acct-1",
      "@ops",
    );
    assert.equal(b.name, "Ops");
    assert.deepEqual(b.allow, ["U1"]);
    assert.equal(b.visibility, "private");
    assert.equal(b.ownerId, "acct-1");
    const file = readFileSync(join(dir, "bridges.json"), "utf8");
    assert.ok(!file.includes("xoxb-1234") && !file.includes("xapp-5678"));
    assert.deepEqual(store.secretsOf(b.id), { botToken: "xoxb-1234", appToken: "xapp-5678" });
    store.link(b.id, { chatId: "C1", botId: "nova" });
    store.link(b.id, { chatId: "C1", botId: "sage", threadId: "t9" });
    const reloaded = new BridgeStore(dir, secrets);
    assert.deepEqual(
      reloaded.get(b.id)?.links.map((l) => [l.chatId, l.botId, l.threadId]),
      [["C1", "sage", "t9"]],
      "one link per chat, saved",
    );
    assert.throws(() => store.link(b.id, { chatId: "bad id", botId: "nova" }), /isn't valid/);
    assert.equal(store.unlink(b.id, "C1").links.length, 0);
    store.remove(b.id);
    assert.equal(store.get(b.id), undefined);
    assert.equal(secrets.get(`bridge:${b.id}/botToken`), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- manager ---

test("credentials are checked before saving; a refusal saves nothing and shows no token", async () => {
  const s = setup();
  try {
    await assert.rejects(
      s.manager.add(
        { kind: "telegram", name: "x", secrets: { botToken: "wrong-token-1234" } },
        null,
        new AbortController().signal,
      ),
      (err: unknown) => err instanceof BridgeAuthError && !err.message.includes("wrong-token-1234"),
    );
    assert.equal(s.store.list().length, 0);
    await assert.rejects(
      s.manager.add({ kind: "slack", name: "x", secrets: { a: "b" } }, null, new AbortController().signal),
      (err: unknown) => err instanceof BridgeError && /Slack bridges aren't available yet/.test(err.message),
    );
    const { bridge } = await addLinked(s);
    assert.equal(bridge.account, "@fake_bot");
    assert.equal(s.manager.status(bridge.id).state, "connected");
  } finally {
    await s.cleanup();
  }
});

test("messages from allowed people reach the linked bot once; others are dropped and counted", async () => {
  const s = setup();
  try {
    const { bridge, conn } = await addLinked(s);
    conn.emit(msg("1"));
    conn.emit(msg("1"));
    conn.emit(msg("2", { userId: "stranger" }));
    conn.emit({ kind: "button", id: "b1", chatId: "chat-1", userId: "stranger", payload: "x", at: 0 });
    conn.emit({ kind: "button", id: "b2", chatId: "chat-1", userId: "u-allowed", payload: "x", at: 0 });
    conn.emit(msg("3", { text: "@Sage you too", replyThread: "th" }));
    await waitFor(() => s.delivered.length === 2 && s.inputs.length === 1, "deliveries");
    assert.deepEqual(
      s.delivered.map((d) => [d.event.id, d.target.botId]),
      [
        ["1", "nova"],
        ["3", "sage"],
      ],
    );
    assert.equal(s.manager.status(bridge.id).dropped, 2);
    // A reply goes back to the chat and thread the message came from.
    const third = s.delivered[1];
    assert.ok(third);
    await third.reply.send({ text: "hi" });
    assert.deepEqual(s.app.sent.at(-1), { chatId: "chat-1", message: { replyThread: "th", text: "hi" } });
  } finally {
    await s.cleanup();
  }
});

test("an unlinked chat gets one short reply, to allowed people only", async () => {
  const s = setup();
  try {
    const { conn } = await addLinked(s);
    conn.emit(msg("1", { chatId: "chat-2", userId: "stranger" }));
    conn.emit(msg("2", { chatId: "chat-2" }));
    conn.emit(msg("3", { chatId: "chat-2" }));
    await waitFor(() => s.app.sent.length >= 1, "the reply");
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(s.app.sent, [{ chatId: "chat-2", message: { text: NOT_LINKED } }]);
    assert.equal(s.delivered.length, 0);
  } finally {
    await s.cleanup();
  }
});

test("unlinked chats allowed people write in are offered to link, newest first, until linked (#344)", async () => {
  let now = 1000;
  const s = setup({ now: () => now });
  try {
    const { bridge, conn } = await addLinked(s);
    const recent = () => s.manager.view(s.store.get(bridge.id) ?? bridge).recentChats;
    conn.emit(msg("1", { chatId: "chat-2", userId: "stranger", chatName: "Secret room" }));
    conn.emit(msg("2", { chatId: "chat-1" }));
    await waitFor(() => s.delivered.length === 1, "the linked message");
    assert.deepEqual(recent(), [], "strangers and linked chats aren't offered");
    conn.emit(msg("3", { chatId: "chat-2", chatName: "Design\u0007 team", userName: "ana" }));
    await waitFor(() => (recent()?.length ?? 0) === 1, "chat-2");
    now = 2000;
    conn.emit(msg("4", { chatId: "chat-3", userName: "bo" }));
    await waitFor(() => (recent()?.length ?? 0) === 2, "chat-3");
    assert.deepEqual(recent(), [
      { chatId: "chat-3", userName: "bo", lastSeen: 2000 },
      { chatId: "chat-2", chatName: "Design  team", userName: "ana", lastSeen: 1000 },
    ]);
    now = 3000;
    conn.emit(msg("5", { chatId: "chat-2" }));
    await waitFor(() => recent()?.[0]?.chatId === "chat-2", "chat-2 seen again");
    assert.deepEqual(recent()?.[0], { chatId: "chat-2", chatName: "Design  team", userName: "ana", lastSeen: 3000 });
    s.store.link(bridge.id, { chatId: "chat-2", botId: "sage" });
    assert.deepEqual(
      recent()?.map((c) => c.chatId),
      ["chat-3"],
      "a linked chat drops out",
    );
    for (let i = 0; i < MAX_RECENT_CHATS + 3; i++) {
      now = 4000 + i;
      conn.emit(msg(`m${i}`, { chatId: `many-${i}` }));
    }
    await waitFor(() => recent()?.[0]?.chatId === `many-${MAX_RECENT_CHATS + 2}`, "the newest");
    assert.equal(recent()?.length, MAX_RECENT_CHATS);
    assert.ok(!recent()?.some((c) => c.chatId === "chat-3"), "the oldest are forgotten");
    await s.manager.remove(bridge.id);
    assert.deepEqual(s.manager.recentChats(bridge), []);
  } finally {
    await s.cleanup();
  }
});

test("a dropped connection reconnects with backoff, and repeats after the reconnect are dropped", async () => {
  const s = setup();
  try {
    const { bridge, conn } = await addLinked(s);
    conn.emit(msg("1"));
    const again = s.app.nextConnection();
    conn.end(new Error(`socket reset ${FAKE_TOKEN}`));
    await waitFor(() => s.manager.status(bridge.id).state === "retrying", "retrying");
    assert.ok(!s.manager.status(bridge.id).error?.includes(FAKE_TOKEN));
    const second = await again;
    second.emit({ kind: "ready" });
    second.emit(msg("1"));
    second.emit(msg("2"));
    await waitFor(() => s.delivered.length === 2, "deliveries");
    assert.deepEqual(
      s.delivered.map((d) => d.event.id),
      ["1", "2"],
    );
  } finally {
    await s.cleanup();
  }
});

test("the app's retry-after sets the wait before reconnecting", async () => {
  const s = setup();
  try {
    const { bridge, conn } = await addLinked(s);
    const before = Date.now();
    conn.end(rateLimited(5_000));
    await waitFor(() => s.manager.status(bridge.id).state === "retrying", "retrying");
    const retryAt = s.manager.status(bridge.id).retryAt ?? 0;
    assert.ok(retryAt - before >= 5_000, "waits at least the app's retry-after");
    assert.equal(s.app.connections.length, 1);
  } finally {
    await s.cleanup();
  }
});

test("refused credentials stop the bridge instead of retrying", async () => {
  const s = setup();
  try {
    const { bridge, conn } = await addLinked(s);
    conn.end(new BridgeAuthError(`The token ${FAKE_TOKEN} was revoked.`));
    await waitFor(() => s.manager.status(bridge.id).state === "failed", "failed");
    assert.equal(s.manager.status(bridge.id).error, "The token [redacted] was revoked.");
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(s.app.connections.length, 1);
  } finally {
    await s.cleanup();
  }
});

test("every loop stops promptly on abort: while connected and while waiting to reconnect", async () => {
  const s = setup({ minMs: 60_000, maxMs: 60_000 });
  try {
    const { bridge, conn } = await addLinked(s);
    let t = Date.now();
    await s.manager.stop(bridge.id);
    assert.ok(conn.signal.aborted);
    assert.ok(Date.now() - t < 500);
    assert.equal(s.manager.status(bridge.id).state, "stopped");
    s.app.failConnects.push(new Error("down"));
    s.manager.start(bridge.id);
    await waitFor(() => s.manager.status(bridge.id).state === "retrying", "retrying");
    t = Date.now();
    await s.manager.stopAll();
    assert.ok(Date.now() - t < 500, "a 60 s backoff is cut short");
  } finally {
    await s.cleanup();
  }
});

test("outbound calls wait out the app's rate limit and keep their order", async () => {
  const s = setup();
  try {
    const { bridge } = await addLinked(s);
    s.app.failSends.push(rateLimited(30));
    const t = Date.now();
    const first = s.manager.send(bridge.id, "chat-1", { text: "one" });
    const second = s.manager.send(bridge.id, "chat-1", { text: "two" });
    await Promise.all([first, second]);
    assert.ok(Date.now() - t >= 25);
    assert.deepEqual(
      s.app.sent.map((x) => x.message.text),
      ["one", "two"],
    );
    s.app.failSends.push(...[1, 2, 3, 4].map(() => rateLimited(1)));
    await assert.rejects(s.manager.send(bridge.id, "chat-1", { text: "x" }), /slow down/);
    assert.equal((await s.manager.send(bridge.id, "chat-1", { text: "after" })).chatId, "chat-1");
  } finally {
    await s.cleanup();
  }
});

test("a saved bridge whose app has no adapter yet shows as failed, not retrying", async () => {
  const s = setup();
  try {
    const b = s.store.create({ kind: "discord", name: "d", secrets: { botToken: "abcd" } }, null);
    s.manager.startAll();
    await waitFor(() => s.manager.status(b.id).state === "failed", "failed");
    assert.match(s.manager.status(b.id).error ?? "", /Discord bridges aren't available yet/);
  } finally {
    await s.cleanup();
  }
});

test("redact hides every secret value", () => {
  assert.equal(redact("a abcd-1 b abcd-1", { t: "abcd-1" }), "a [redacted] b [redacted]");
});

// --- routes ---

test("routes: add, list by access, owner-only delete, links only to visible bots, no token in answers", async () => {
  const s = setup();
  const owner = { kind: "person", id: "acct-1", role: "member" } as const;
  const other = { kind: "person", id: "acct-2", role: "member" } as const;
  const me = { person: owner, ownerId: "acct-1", seesBot: (id: string) => id === "nova" };
  const them = { person: other, ownerId: "acct-2", seesBot: () => true };
  const signal = new AbortController().signal;
  try {
    const opened = s.app.nextConnection();
    const bad = await bridgeRoute(
      s.manager,
      s.store,
      me,
      "POST",
      [],
      { kind: "telegram", name: "T", secrets: { botToken: "nope-nope" } },
      signal,
    );
    assert.equal(bad.status, 502);
    assert.ok(!JSON.stringify(bad.body).includes("nope-nope"));
    const made = await bridgeRoute(
      s.manager,
      s.store,
      me,
      "POST",
      [],
      { kind: "telegram", name: "T", secrets: { botToken: FAKE_TOKEN }, allow: ["u1"] },
      signal,
    );
    assert.equal(made.status, 201);
    assert.ok(!JSON.stringify(made.body).includes(FAKE_TOKEN));
    await opened;
    const id = (made.body as { id: string }).id;
    assert.equal(((await bridgeRoute(s.manager, s.store, me, "GET", [], {}, signal)).body as unknown[]).length, 1);
    assert.equal(((await bridgeRoute(s.manager, s.store, them, "GET", [], {}, signal)).body as unknown[]).length, 0);
    assert.equal((await bridgeRoute(s.manager, s.store, them, "DELETE", [id], {}, signal)).status, 404);
    const hidden = await bridgeRoute(s.manager, s.store, me, "PUT", [id, "links", "c1"], { botId: "sage" }, signal);
    assert.equal(hidden.status, 400);
    const linked = await bridgeRoute(s.manager, s.store, me, "PUT", [id, "links", "c1"], { botId: "nova" }, signal);
    assert.equal(linked.status, 200);
    assert.equal((linked.body as Bridge).links[0]?.botId, "nova");
    const mine = (await bridgeRoute(s.manager, s.store, me, "GET", [], {}, signal)).body as PublicBridge[];
    assert.deepEqual(mine[0]?.recentChats, [], "the owner gets the chats to link");
    const renamed = await bridgeRoute(s.manager, s.store, me, "PATCH", [id], { name: "New", allow: ["u2"] }, signal);
    assert.deepEqual([(renamed.body as Bridge).name, (renamed.body as Bridge).allow], ["New", ["u2"]]);
    s.store.update(id, { visibility: "team" });
    assert.equal((await bridgeRoute(s.manager, s.store, them, "DELETE", [id], {}, signal)).status, 403);
    const theirs = (await bridgeRoute(s.manager, s.store, them, "GET", [], {}, signal)).body as PublicBridge[];
    assert.equal(theirs.length, 1);
    assert.equal(theirs[0]?.recentChats, undefined, "only the owner sees who wrote where");
    const opened2 = s.app.nextConnection();
    const checked = await bridgeRoute(s.manager, s.store, me, "POST", [id, "check"], {}, signal);
    assert.equal(checked.status, 200);
    await opened2;
    assert.equal((await bridgeRoute(s.manager, s.store, me, "DELETE", [id], {}, signal)).status, 204);
    assert.equal(s.store.list().length, 0);
    assert.equal(
      readNewBridge({ kind: "fax", name: "x", secrets: {} }),
      "kind must be one of slack, telegram, discord, teams, whatsapp, matrix, signal, email.",
    );
  } finally {
    await s.cleanup();
  }
});
