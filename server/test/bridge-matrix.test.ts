// Matrix bridge (#353): whoami, /sync with a saved position, invites, idempotent sends, m.replace edits, reaction
// approvals, media, encrypted rooms and errors, against a fake homeserver. Offline.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type AdapterHost, BridgeAuthError, BridgeError, RetryAfterError } from "../src/bridges/adapter.ts";
import { cardMessage } from "../src/bridges/approvals.ts";
import { BridgeManager, type Delivery } from "../src/bridges/manager.ts";
import { cardNumber, ENCRYPTED_NOTICE, MatrixAdapter, matrixFactory, matrixInbound } from "../src/bridges/matrix.ts";
import { BridgeStore } from "../src/bridges/store.ts";
import { MemorySecretStore } from "../src/secrets.ts";
import type { Bridge, BridgeEvent } from "../src/types.ts";
import { type FakeMatrix, MX_SELF, MX_TOKEN, startFakeMatrix } from "./fakes/matrix.ts";

const SECRETS = { accessToken: MX_TOKEN };
const ANN = "@ann:fake.test";
const ROOM = "!room:fake.test";
const APPROVE = "\u{2705}";
const DENY = "\u{274C}";
const THUMBS = "\u{1F44D}";

async function waitFor(check: () => boolean, what: string, ms = 3000): Promise<void> {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

async function withMatrix(fn: (mx: FakeMatrix) => Promise<void>): Promise<void> {
  const mx = await startFakeMatrix();
  try {
    await fn(mx);
  } finally {
    await mx.close();
  }
}

function memoryHost(initial?: unknown): AdapterHost & { value: unknown } {
  const host = {
    value: initial,
    publicUrl: undefined,
    state: { get: () => host.value, set: (v: unknown) => (host.value = structuredClone(v)) },
  };
  return host;
}

function bridgeOf(mx: FakeMatrix, extra: Partial<Bridge> = {}): Bridge {
  return {
    id: "b1",
    ownerId: null,
    visibility: "private",
    kind: "matrix",
    name: "Matrix",
    secretRefs: ["accessToken"],
    allow: [ANN],
    links: [],
    config: { homeserver: `${mx.base}/` },
    createdAt: 1,
    ...extra,
  };
}

/** A connected adapter whose first (history-skipping) sync is done, so later batches are answered. */
async function syncing(mx: FakeMatrix, opts: { host?: ReturnType<typeof memoryHost>; bridge?: Partial<Bridge> } = {}) {
  const host = opts.host ?? memoryHost();
  const adapter = new MatrixAdapter(bridgeOf(mx, opts.bridge), SECRETS, host, { syncTimeoutMs: 2000 });
  const controller = new AbortController();
  const events: BridgeEvent[] = [];
  const before = mx.calls.length;
  const done = adapter.connect(controller.signal, (e) => events.push(e));
  const syncs = () => mx.calls.slice(before).filter((c) => c.path.endsWith("/sync")).length;
  await waitFor(() => syncs() >= 2 && mx.waiting() === 1, "a waiting sync");
  return { adapter, controller, events, done, host };
}

const ev = (id: string, type: string, content: Record<string, unknown>, sender = ANN) => ({
  event_id: id,
  type,
  sender,
  origin_server_ts: 1_700_000_000_000,
  content,
});
const text = (id: string, body: string, sender = ANN) => ev(id, "m.room.message", { msgtype: "m.text", body }, sender);
const joined = (room: string, events: unknown[], stateEvents: unknown[] = []) => ({
  join: { [room]: { timeline: { events }, state: { events: stateEvents } } },
});

test("check: whoami names the account; a refused token is an auth error; a bad homeserver is refused", async () => {
  await withMatrix(async (mx) => {
    const factory = matrixFactory();
    assert.equal(factory.kind, "matrix");
    assert.deepEqual(factory.secretNames, ["accessToken"]);
    assert.deepEqual(
      factory.fields?.map((f) => [f.name, f.secret, f.required]),
      [
        ["homeserver", false, true],
        ["accessToken", true, true],
      ],
    );
    const signal = new AbortController().signal;
    assert.deepEqual(await factory.check(SECRETS, signal, { homeserver: mx.base }), { account: MX_SELF });
    assert.equal(mx.calls.at(-1)?.path, "/_matrix/client/v3/account/whoami");
    await assert.rejects(factory.check({ accessToken: "wrong" }, signal, { homeserver: mx.base }), BridgeAuthError);
    await assert.rejects(factory.check({}, signal, { homeserver: mx.base }), BridgeAuthError);
    await assert.rejects(factory.check(SECRETS, signal, { homeserver: "ftp://x" }), BridgeError);
    await assert.rejects(factory.check(SECRETS, signal, {}), /homeserver's address/);
  });
});

test("sync: ready at once, then 30 s polls with the filter; messages, edits, deletes and files map", async () => {
  await withMatrix(async (mx) => {
    const { controller, events, done } = await syncing(mx);
    const syncs = mx.calls.filter((c) => c.path.endsWith("/sync"));
    assert.deepEqual(events, [{ kind: "ready" }]);
    assert.equal(syncs[0]?.query.timeout, "0", "the first sync returns at once");
    assert.equal(syncs[0]?.query.since, undefined);
    assert.equal(syncs[1]?.query.timeout, "2000");
    assert.equal(syncs[1]?.query.since, "s0");
    const filter = JSON.parse(syncs[0]?.query.filter ?? "{}") as { room: { timeline: { types: string[] } } };
    for (const type of ["m.room.message", "m.reaction", "m.room.member", "m.room.name", "m.room.encryption"]) {
      assert.ok(filter.room.timeline.types.includes(type), type);
    }
    assert.equal(new MatrixAdapter(bridgeOf(mx), SECRETS).limits.editIntervalMs, 1500);

    mx.batch(
      joined(ROOM, [
        text("$1", "hello"),
        text("$own", "my own", MX_SELF),
        ev("$2", "m.room.message", {
          msgtype: "m.text",
          body: "* fixed",
          "m.new_content": { msgtype: "m.text", body: "fixed" },
          "m.relates_to": { rel_type: "m.replace", event_id: "$1" },
        }),
        ev("$3", "m.room.message", {
          msgtype: "m.text",
          body: "> <@bo:fake.test> earlier\n\nthe answer",
          "m.relates_to": { "m.in_reply_to": { event_id: "$0" } },
        }),
        ev("$4", "m.room.message", {
          msgtype: "m.file",
          body: "notes.txt",
          url: "mxc://fake.test/abc",
          info: { size: 12, mimetype: "text/plain" },
        }),
        { ...ev("$5", "m.room.redaction", {}), redacts: "$1" },
        ev("$6", "m.room.member", { membership: "join" }),
      ]),
    );
    await waitFor(() => events.length === 6, "five events after ready");
    const at = 1_700_000_000_000;
    assert.deepEqual(events.slice(1), [
      { kind: "message", id: "$1", chatId: ROOM, userId: ANN, text: "hello", at },
      { kind: "edit", id: "$2", messageId: "$1", chatId: ROOM, userId: ANN, text: "fixed", at },
      { kind: "message", id: "$3", chatId: ROOM, userId: ANN, text: "the answer", at },
      {
        kind: "message",
        id: "$4",
        chatId: ROOM,
        userId: ANN,
        text: "",
        files: [{ id: "mxc://fake.test/abc", name: "notes.txt", size: 12, contentType: "text/plain" }],
        at,
      },
      { kind: "delete", id: "$5", messageId: "$1", chatId: ROOM, userId: ANN, at },
    ]);
    // Aborting a waiting long poll returns at once.
    const started = Date.now();
    controller.abort();
    await done;
    assert.ok(Date.now() - started < 1000);
  });
});

test("next_batch is saved after each batch: a new adapter resumes without replays, and a new bridge skips history", async () => {
  await withMatrix(async (mx) => {
    mx.batch(joined(ROOM, [text("$old", "from before the bridge")]));
    const first = await syncing(mx);
    assert.deepEqual(first.events, [{ kind: "ready" }], "history isn't answered");
    assert.deepEqual(first.host.value, { nextBatch: "s1", cards: [], encrypted: [] });
    mx.batch(joined(ROOM, [text("$new", "now")]));
    await waitFor(() => first.events.length === 2, "the new message");
    await waitFor(() => first.adapter.position === "s2", "the position saved");
    first.controller.abort();
    await first.done;
    await waitFor(() => mx.waiting() === 0, "the old poll closed");

    const again = await syncing(mx, { host: first.host });
    const resumed = mx.calls.filter((c) => c.path.endsWith("/sync")).at(-2);
    assert.equal(resumed?.query.since, "s2");
    mx.batch(joined(ROOM, [text("$later", "later")]));
    await waitFor(() => again.events.length === 2, "only the later message");
    assert.equal(again.events[1]?.kind === "message" && again.events[1].id, "$later");
    again.controller.abort();
    await again.done;
  });
});

test("invites: joined only from allowed people", async () => {
  await withMatrix(async (mx) => {
    const { controller, done } = await syncing(mx);
    const invite = (room: string, inviter: string) => ({
      invite: {
        [room]: {
          invite_state: {
            events: [{ type: "m.room.member", state_key: MX_SELF, sender: inviter, content: { membership: "invite" } }],
          },
        },
      },
    });
    mx.batch(invite("!a:fake.test", "@stranger:fake.test"));
    mx.batch(invite("!b:fake.test", ANN));
    await waitFor(() => mx.calls.some((c) => c.path.endsWith("/join")), "a join");
    await waitFor(() => mx.waiting() === 1, "the next sync");
    const joins = mx.calls.filter((c) => c.path.endsWith("/join")).map((c) => c.path);
    assert.deepEqual(joins, ["/_matrix/client/v3/rooms/!b:fake.test/join"]);
    controller.abort();
    await done;
  });
});

test("send: HTML and body; a retried send reuses its txn id and posts once", async () => {
  await withMatrix(async (mx) => {
    const adapter = new MatrixAdapter(bridgeOf(mx), SECRETS, memoryHost());
    const signal = new AbortController().signal;
    const ref = await adapter.send(ROOM, { text: "**Done** with `x`\nnext" }, signal);
    assert.equal(ref.chatId, ROOM);
    assert.deepEqual(mx.sent[0]?.content, {
      msgtype: "m.text",
      body: "**Done** with `x`\nnext",
      format: "org.matrix.custom.html",
      formatted_body: "<b>Done</b> with <code>x</code><br>next",
    });

    mx.failWith("/send/", 429, { errcode: "M_LIMIT_EXCEEDED", retry_after_ms: 1234 });
    const err = await adapter.send(ROOM, { text: "once" }, signal).catch((e: unknown) => e);
    assert.ok(err instanceof RetryAfterError);
    assert.equal(err.retryAfterMs, 1234);
    await adapter.send(ROOM, { text: "once" }, signal);
    const puts = mx.calls.filter((c) => c.method === "PUT").map((c) => c.path.split("/").at(-1));
    assert.equal(puts.length, 3);
    assert.equal(puts[1], puts[2], "the retry reuses the txn id");
    assert.notEqual(puts[0], puts[1]);
    assert.equal(mx.sent.length, 2);

    // A homeserver that saw the first try answers the retry with the same event: no double post.
    const fresh = await adapter.send(ROOM, { text: "twice" }, signal);
    const txn = mx.sent.at(-1)?.txn ?? "";
    const before = mx.sent.length;
    const res = await fetch(`${mx.base}/_matrix/client/v3/rooms/${ROOM}/send/m.room.message/${txn}`, {
      method: "PUT",
      headers: { authorization: `Bearer ${MX_TOKEN}`, "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(((await res.json()) as { event_id: string }).event_id, fresh.id);
    assert.equal(mx.sent.length, before);
  });
});

test("edits are m.replace relations", async () => {
  await withMatrix(async (mx) => {
    const adapter = new MatrixAdapter(bridgeOf(mx), SECRETS, memoryHost());
    const signal = new AbortController().signal;
    const ref = await adapter.send(ROOM, { text: "Work" }, signal);
    await adapter.edit(ref, { text: "Working" }, signal);
    assert.deepEqual(mx.sent[1]?.content, {
      msgtype: "m.text",
      body: "* Working",
      "m.new_content": { msgtype: "m.text", body: "Working" },
      "m.relates_to": { rel_type: "m.replace", event_id: ref.id },
    });
    assert.equal(adapter.limits.canEdit, true);
    assert.equal(adapter.limits.buttons, 0);
  });
});

test("a ✅ / ❌ reaction on a card becomes approve N / deny N; others are ignored", async () => {
  await withMatrix(async (mx) => {
    const { adapter, controller, events, done, host } = await syncing(mx);
    const signal = new AbortController().signal;
    const card = cardMessage({ summary: "Delete a file", tool: "shell" } as never, 3, { approve: "a", deny: "d" });
    assert.equal(cardNumber(card.text), 3, "the card's wording still carries its number");
    // buttons: 0, so the core strips buttons before the adapter sees the card.
    const ref = await adapter.send(ROOM, { text: card.text }, signal);
    const plain = await adapter.send(ROOM, { text: "not a card" }, signal);
    assert.deepEqual((host.value as { cards: unknown }).cards, [[ref.id, 3]]);
    const react = (id: string, target: string, key: string, sender = ANN) =>
      ev(id, "m.reaction", { "m.relates_to": { rel_type: "m.annotation", event_id: target, key } }, sender);
    mx.batch(
      joined(ROOM, [
        react("$r1", ref.id, `${APPROVE}\u{FE0F}`),
        react("$r2", ref.id, DENY, "@bo:fake.test"),
        react("$r3", ref.id, THUMBS),
        react("$r4", plain.id, APPROVE),
        react("$r5", ref.id, APPROVE, MX_SELF),
      ]),
    );
    await waitFor(() => adapter.position === "s1", "the batch handled");
    const at = 1_700_000_000_000;
    assert.deepEqual(events.slice(1), [
      { kind: "message", id: "$r1", chatId: ROOM, userId: ANN, text: "approve 3", at },
      { kind: "message", id: "$r2", chatId: ROOM, userId: "@bo:fake.test", text: "deny 3", at },
    ]);
    controller.abort();
    await done;
    // Kept across restarts.
    const next = new MatrixAdapter(bridgeOf(mx), SECRETS, host);
    assert.ok(next instanceof MatrixAdapter);
    assert.deepEqual((host.value as { cards: unknown }).cards, [[ref.id, 3]]);
  });
});

test("through the manager: a reaction from an allowed person reaches the bot as approve N, a stranger's is dropped", async () => {
  await withMatrix(async (mx) => {
    const dir = mkdtempSync(join(tmpdir(), "bridge-matrix-"));
    const store = new BridgeStore(dir, new MemorySecretStore());
    const delivered: Delivery[] = [];
    const manager = new BridgeManager({
      store,
      factories: [matrixFactory({ syncTimeoutMs: 2000 })],
      sink: {
        visibleBots: () => [{ id: "nova", name: "Nova" }],
        message: async (d) => {
          delivered.push(d);
        },
      },
      backoff: { minMs: 5, maxMs: 20, random: () => 0 },
    });
    try {
      const signal = new AbortController().signal;
      const bridge = await manager.add(
        { kind: "matrix", name: "MX", secrets: SECRETS, config: { homeserver: mx.base }, allow: [ANN] },
        null,
        signal,
      );
      assert.equal(bridge.account, MX_SELF);
      store.link(bridge.id, { chatId: ROOM, botId: "nova" });
      manager.start(bridge.id);
      await waitFor(() => manager.status(bridge.id).state === "connected" && mx.waiting() === 1, "connected");
      const card = cardMessage({ summary: "Run it", tool: "shell" } as never, 1, { approve: "a", deny: "d" });
      const ref = await manager.send(bridge.id, ROOM, card);
      assert.equal(mx.sent.at(-1)?.content.body, card.text, "sent without buttons");
      const react = (id: string, sender: string) =>
        ev(id, "m.reaction", { "m.relates_to": { rel_type: "m.annotation", event_id: ref.id, key: APPROVE } }, sender);
      mx.batch(joined(ROOM, [react("$x", "@stranger:fake.test"), react("$y", ANN)]));
      await waitFor(() => delivered.length === 1 && manager.status(bridge.id).dropped === 1, "one delivered");
      assert.equal(delivered[0]?.event.text, "approve 1");
      assert.equal(delivered[0]?.event.userId, ANN);
      assert.ok(!JSON.stringify(manager.view(store.get(bridge.id) ?? bridge)).includes(MX_TOKEN));
    } finally {
      await manager.stopAll();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("files: downloads use authenticated media, falling back to v3; uploads go to v3", async () => {
  await withMatrix(async (mx) => {
    const dir = mkdtempSync(join(tmpdir(), "bridge-matrix-files-"));
    try {
      const adapter = new MatrixAdapter(bridgeOf(mx), SECRETS, memoryHost());
      const signal = new AbortController().signal;
      mx.media.set("abc", Buffer.from("file body"));
      const file = { id: "mxc://fake.test/abc", name: "a.txt", size: 9 };
      assert.equal(Buffer.from(await adapter.download(file, signal)).toString(), "file body");
      assert.equal(mx.calls.at(-1)?.path, "/_matrix/client/v1/media/download/fake.test/abc");
      mx.legacyMedia = true;
      assert.equal(Buffer.from(await adapter.download(file, signal)).toString(), "file body");
      assert.equal(mx.calls.at(-1)?.path, "/_matrix/media/v3/download/fake.test/abc");
      await assert.rejects(adapter.download({ ...file, id: "https://x/y" }, signal), BridgeError);

      const path = join(dir, "chart.png");
      writeFileSync(path, "png bytes");
      await adapter.send(ROOM, { text: "Here it is", files: [{ name: "chart.png", path }] }, signal);
      const upload = mx.calls.find((c) => c.path === "/_matrix/media/v3/upload");
      assert.equal(upload?.query.filename, "chart.png");
      assert.deepEqual(upload?.body, { bytes: 9, type: "image/png" });
      assert.deepEqual(mx.sent.at(-1)?.content, {
        msgtype: "m.image",
        body: "chart.png",
        filename: "chart.png",
        url: "mxc://fake.test/m2",
        info: { size: 9, mimetype: "image/png" },
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("encrypted rooms: an invite gets one plain reply and a leave, shows as encrypted; sends there are refused", async () => {
  await withMatrix(async (mx) => {
    const { adapter, controller, events, done, host } = await syncing(mx);
    const SECRET_ROOM = "!secret:fake.test";
    mx.batch({
      invite: {
        [SECRET_ROOM]: {
          invite_state: {
            events: [
              { type: "m.room.member", state_key: MX_SELF, sender: ANN, content: { membership: "invite" } },
              { type: "m.room.encryption", state_key: "", sender: ANN, content: { algorithm: "m.megolm.v1.aes-sha2" } },
              { type: "m.room.name", state_key: "", sender: ANN, content: { name: "Secrets" } },
            ],
          },
        },
      },
    });
    await waitFor(() => mx.calls.some((c) => c.path.endsWith("/leave")), "the leave");
    assert.deepEqual(
      mx.calls.filter((c) => c.method !== "GET").map((c) => c.path.split("/").at(c.method === "PUT" ? -3 : -1)),
      ["join", "send", "leave"],
    );
    assert.equal(mx.sent.length, 1);
    assert.deepEqual(mx.sent[0]?.content, { msgtype: "m.notice", body: ENCRYPTED_NOTICE });
    await waitFor(() => events.length === 2, "the recent-chat marker");
    assert.deepEqual(events[1], {
      kind: "message",
      id: `encrypted:${SECRET_ROOM}`,
      chatId: SECRET_ROOM,
      userId: ANN,
      text: "",
      at: (events[1] as { at: number }).at,
    });
    const signal = new AbortController().signal;
    assert.deepEqual(await adapter.chatInfo(SECRET_ROOM, signal), { name: "Secrets", encrypted: true });
    await assert.rejects(adapter.send(SECRET_ROOM, { text: "hi" }, signal), /encrypted/);
    assert.equal(mx.sent.length, 1);
    assert.deepEqual((host.value as { encrypted: string[] }).encrypted, [SECRET_ROOM]);

    // A joined room that turns encrypted: told once, left, and its later events aren't read.
    mx.batch(joined(ROOM, [ev("$enc", "m.room.encryption", { algorithm: "m.megolm.v1.aes-sha2" })]));
    mx.batch(joined(ROOM, [ev("$m", "m.room.encrypted", { ciphertext: "x" }), text("$t", "plain?")]));
    await waitFor(() => adapter.position === "s3", "both batches");
    assert.equal(mx.sent.filter((s) => s.room === ROOM).length, 1);
    assert.equal(mx.calls.filter((c) => c.path.endsWith(`${ROOM}/leave`)).length, 1);
    assert.ok(!events.some((e) => e.kind === "message" && e.id === "$t"));
    controller.abort();
    await done;
  });
});

test("chatInfo reads m.room.name and m.room.encryption", async () => {
  await withMatrix(async (mx) => {
    const adapter = new MatrixAdapter(bridgeOf(mx), SECRETS, memoryHost());
    const signal = new AbortController().signal;
    mx.state.set(ROOM, { "m.room.name": { name: "Team" } });
    assert.deepEqual(await adapter.chatInfo(ROOM, signal), { name: "Team" });
    mx.state.set(ROOM, { "m.room.encryption": { algorithm: "m.megolm.v1.aes-sha2" } });
    assert.deepEqual(await adapter.chatInfo(ROOM, signal), { encrypted: true });
    mx.failWith("/state/", 403, { errcode: "M_FORBIDDEN" });
    await assert.rejects(adapter.chatInfo(ROOM, signal), /M_FORBIDDEN/);
  });
});

test("errors: 429 retry_after_ms is RetryAfterError; M_UNKNOWN_TOKEN stops the bridge", async () => {
  await withMatrix(async (mx) => {
    mx.failWith("/sync", 429, { errcode: "M_LIMIT_EXCEEDED", retry_after_ms: 2500 });
    const adapter = new MatrixAdapter(bridgeOf(mx), SECRETS, memoryHost());
    const err = await adapter.connect(new AbortController().signal, () => {}).catch((e: unknown) => e);
    assert.ok(err instanceof RetryAfterError);
    assert.equal(err.retryAfterMs, 2500);

    const refused = new MatrixAdapter(bridgeOf(mx), { accessToken: "revoked" }, memoryHost());
    const auth = await refused.connect(new AbortController().signal, () => {}).catch((e: unknown) => e);
    assert.ok(auth instanceof BridgeAuthError);
    assert.ok(!String(auth.message).includes("revoked"));

    const dir = mkdtempSync(join(tmpdir(), "bridge-matrix-auth-"));
    const store = new BridgeStore(dir, new MemorySecretStore());
    const manager = new BridgeManager({
      store,
      factories: [matrixFactory({ syncTimeoutMs: 2000 })],
      sink: { visibleBots: () => [], message: async () => {} },
      backoff: { minMs: 5, maxMs: 20, random: () => 0 },
    });
    try {
      const bridge = await manager.add(
        { kind: "matrix", name: "MX", secrets: SECRETS, config: { homeserver: mx.base } },
        null,
        new AbortController().signal,
      );
      mx.failWith("/whoami", 401, { errcode: "M_UNKNOWN_TOKEN", error: "Token revoked" });
      manager.start(bridge.id);
      await waitFor(() => manager.status(bridge.id).state === "failed", "stopped");
      assert.match(manager.status(bridge.id).error ?? "", /refused the access token/);
    } finally {
      await manager.stopAll();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("matrixInbound skips the bot's own events and empty messages", () => {
  assert.deepEqual(matrixInbound(ROOM, text("$1", "hi", MX_SELF), MX_SELF), []);
  assert.deepEqual(matrixInbound(ROOM, text("$1", "  ", ANN), MX_SELF), []);
  assert.deepEqual(
    matrixInbound(ROOM, ev("$1", "m.room.message", { msgtype: "m.location", body: "geo" }), MX_SELF),
    [],
  );
});
