// Signal bridge (#354): check, QR link, the websocket receive and event mapping, sends with attachments, typing, text
// approvals, sync messages and the server URL guard, against a fake signal-cli REST server. Offline.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BridgeAuthError, BridgeError, RetryAfterError } from "../src/bridges/adapter.ts";
import { fitButtons } from "../src/bridges/manager.ts";
import { isPrivateHost, SIGNAL_LIMITS, serverUrl, signalFactory, toInbound } from "../src/bridges/signal.ts";
import type { Bridge, BridgeEvent } from "../src/types.ts";
import { envelope, FakeSignal, QR_PNG, SIGNAL_NUMBER } from "./fakes/signal.ts";

const ALICE = "+15552223333";
const GROUP_INTERNAL = "aGVsbG8tZ3JvdXA=";
const GROUP_ID = `group.${Buffer.from(GROUP_INTERNAL).toString("base64")}`;

function bridge(url: string, allow: string[] = [ALICE]): Bridge {
  return {
    id: "b1",
    ownerId: null,
    visibility: "private",
    kind: "signal",
    name: "Signal",
    secretRefs: [],
    allow,
    links: [],
    config: { serverUrl: url, number: SIGNAL_NUMBER },
    createdAt: 0,
  };
}

async function waitFor(check: () => boolean, what: string, ms = 3000): Promise<void> {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

async function withSignal(run: (fake: FakeSignal) => Promise<void>): Promise<void> {
  const fake = new FakeSignal();
  await fake.start();
  try {
    await run(fake);
  } finally {
    await fake.close();
  }
}

async function open(fake: FakeSignal, opts: Parameters<typeof signalFactory>[0] = {}) {
  const a = signalFactory(opts).create(bridge(fake.url), {});
  const ctl = new AbortController();
  const events: BridgeEvent[] = [];
  const socket = fake.nextSocket();
  const done = a.connect(ctl.signal, (e) => events.push(e));
  const s = await socket;
  await waitFor(() => events.some((e) => e.kind === "ready"), "ready");
  return { a, ctl, events, s, done };
}

test("check: the server must be in json-rpc mode and have the number linked", async () => {
  await withSignal(async (fake) => {
    const f = signalFactory();
    const ctl = new AbortController();
    const config = { serverUrl: fake.url, number: SIGNAL_NUMBER };
    assert.deepEqual(await f.check({}, ctl.signal, config), { account: SIGNAL_NUMBER });
    assert.deepEqual(
      fake.calls.map((c) => c.path),
      ["/v1/about", "/v1/accounts"],
    );
    fake.accounts = [];
    await assert.rejects(
      f.check({}, ctl.signal, config),
      (e) => e instanceof BridgeAuthError && /QR code/.test(e.message),
    );
    fake.mode = "normal";
    await assert.rejects(f.check({}, ctl.signal, config), /json-rpc/);
    await assert.rejects(f.check({}, ctl.signal, { serverUrl: fake.url, number: "555" }), /country code/);
  });
});

test("check: an unreachable server is a plain error", async () => {
  const fake = new FakeSignal();
  await fake.start();
  const url = fake.url;
  await fake.close();
  await assert.rejects(
    signalFactory().check({}, new AbortController().signal, { serverUrl: url, number: SIGNAL_NUMBER }),
    (e) => e instanceof BridgeError && /Couldn't reach/.test(e.message),
  );
});

test("the factory declares its fields: server URL with the compose default, number, the remote override; no secrets", () => {
  const f = signalFactory();
  assert.equal(f.kind, "signal");
  assert.deepEqual(f.secretNames, []);
  assert.deepEqual(
    f.fields?.map((x) => [x.name, x.secret, x.required, x.default]),
    [
      ["serverUrl", false, false, "http://signal-cli:8080"],
      ["number", false, true, undefined],
      ["allowRemote", false, false, undefined],
    ],
  );
});

test("a server URL off this machine or the compose network is refused unless the owner says it's secured", () => {
  for (const ok of ["http://signal-cli:8080", "http://localhost:8080", "http://127.0.0.1:8080", "http://[::1]:8080"]) {
    assert.equal(serverUrl({ serverUrl: ok }), ok.replace(/\/$/, ""), ok);
  }
  assert.equal(serverUrl({}), "http://signal-cli:8080");
  for (const bad of [
    "http://signal.example.com:8080",
    "http://10.0.0.5:8080",
    "http://192.168.1.2",
    "http://[fe80::1]",
  ]) {
    assert.throws(() => serverUrl({ serverUrl: bad }), /no password/, bad);
    assert.equal(serverUrl({ serverUrl: bad, allowRemote: "Yes" }).startsWith("http"), true);
  }
  assert.throws(() => serverUrl({ serverUrl: "ftp://signal-cli" }), /http/);
  assert.throws(() => serverUrl({ serverUrl: "not a url" }), /valid/);
  assert.equal(isPrivateHost("signal-cli"), true);
  assert.equal(isPrivateHost("127.8.0.1"), true);
  assert.equal(isPrivateHost("8.8.8.8"), false);
});

test("linking: the QR code comes from the server's /v1/qrcodelink, named for the gateway", async () => {
  await withSignal(async (fake) => {
    const png = await signalFactory().linkQr({ serverUrl: fake.url }, new AbortController().signal);
    assert.deepEqual([...png], [...QR_PNG]);
    assert.equal(fake.calls.at(-1)?.path, "/v1/qrcodelink?device_name=SmartyPrompts");
    // The guard applies before anything is asked of a remote server.
    await assert.rejects(
      signalFactory().linkQr({ serverUrl: "http://signal.example.com" }, new AbortController().signal),
      /no password/,
    );
  });
});

test("receive: the websocket's direct and group messages become events; the linked number's own are ignored", async () => {
  await withSignal(async (fake) => {
    const { ctl, events, s, done } = await open(fake);
    assert.equal(s.path, `/v1/receive/${encodeURIComponent(SIGNAL_NUMBER)}`);
    s.send(
      envelope({
        source: ALICE,
        sourceNumber: ALICE,
        sourceName: "Alice",
        timestamp: 1001,
        dataMessage: { timestamp: 1001, message: "hello" },
      }),
    );
    // A sync message: what the linked phone itself sent.
    s.send(
      envelope({
        source: SIGNAL_NUMBER,
        sourceNumber: SIGNAL_NUMBER,
        timestamp: 1002,
        syncMessage: { sentMessage: { destination: ALICE, timestamp: 1002, message: "from my phone" } },
      }),
    );
    // Receipts and typing carry no data message.
    s.send(envelope({ sourceNumber: ALICE, timestamp: 1003, receiptMessage: { isRead: true, timestamps: [1] } }));
    s.send(envelope({ sourceNumber: ALICE, timestamp: 1004, typingMessage: { action: "STARTED" } }));
    s.send(
      envelope({
        sourceNumber: ALICE,
        sourceName: "Alice",
        timestamp: 1005,
        dataMessage: {
          timestamp: 1005,
          message: "￼ can you look?",
          mentions: [{ name: "Smarty", number: SIGNAL_NUMBER, start: 0, length: 1 }],
          groupInfo: { groupId: GROUP_INTERNAL, type: "DELIVER" },
        },
      }),
    );
    await waitFor(() => events.filter((e) => e.kind === "message").length === 2, "two messages");
    const [dm, group] = events.filter((e) => e.kind === "message");
    assert.deepEqual(dm, {
      kind: "message",
      id: `${ALICE}:1001`,
      chatId: ALICE,
      userId: ALICE,
      userName: "Alice",
      chatName: "Alice",
      text: "hello",
      at: 1001,
    });
    assert.equal(group?.kind === "message" && group.chatId, GROUP_ID);
    assert.equal(group?.kind === "message" && group.text, "@Smarty can you look?");
    assert.equal(group?.kind === "message" && group.chatName, undefined);
    ctl.abort();
    await done;
  });
});

test("event mapping: dedupe ids are sender + timestamp; edits, deletes and attachments", () => {
  const base = { sourceNumber: ALICE, timestamp: 2000 };
  const edit = toInbound(
    envelope({ ...base, editMessage: { targetSentTimestamp: 1001, dataMessage: { timestamp: 2000, message: "hi!" } } }),
    SIGNAL_NUMBER,
  );
  assert.deepEqual(edit, {
    kind: "edit",
    id: `${ALICE}:1001@2000`,
    messageId: `${ALICE}:1001`,
    chatId: ALICE,
    userId: ALICE,
    text: "hi!",
    at: 2000,
  });
  const del = toInbound(
    envelope({ ...base, dataMessage: { timestamp: 2000, remoteDelete: { timestamp: 1001 } } }),
    SIGNAL_NUMBER,
  );
  assert.equal(del?.kind === "delete" && del.messageId, `${ALICE}:1001`);
  const file = toInbound(
    envelope({
      ...base,
      dataMessage: {
        timestamp: 2000,
        attachments: [{ id: "abc.png", filename: "cat.png", size: 12, contentType: "image/png" }],
      },
    }),
    SIGNAL_NUMBER,
  );
  assert.deepEqual(file?.kind === "message" && file.files, [
    { id: "abc.png", name: "cat.png", size: 12, contentType: "image/png" },
  ]);
  // The same message twice has the same id, so the core's dedupe drops the second.
  const once = toInbound(envelope({ ...base, dataMessage: { timestamp: 2000, message: "x" } }), SIGNAL_NUMBER);
  const twice = toInbound(envelope({ ...base, dataMessage: { timestamp: 2000, message: "x" } }), SIGNAL_NUMBER);
  assert.equal(once?.kind === "message" && once.id, `${ALICE}:2000`);
  assert.equal(twice?.kind === "message" && twice.id, `${ALICE}:2000`);
  // From the linked number itself, even without a sync wrapper.
  assert.equal(
    toInbound(envelope({ sourceNumber: SIGNAL_NUMBER, timestamp: 1, dataMessage: { message: "me" } }), SIGNAL_NUMBER),
    undefined,
  );
  assert.equal(toInbound("nonsense", SIGNAL_NUMBER), undefined);
});

test("send: /v2/send with text and base64 attachments to a person or a group; the ref is sender + timestamp", async () => {
  const dir = mkdtempSync(join(tmpdir(), "signal-"));
  try {
    await withSignal(async (fake) => {
      const a = signalFactory().create(bridge(fake.url), {});
      const ctl = new AbortController();
      const path = join(dir, "notes.txt");
      writeFileSync(path, "hello file");
      const ref = await a.send(ALICE, { text: "**done**", files: [{ name: "notes.txt", path }] }, ctl.signal);
      assert.equal(ref.chatId, ALICE);
      assert.match(ref.id, /^\+15550001111:\d+$/);
      const sent = fake.calls.find((c) => c.path === "/v2/send");
      assert.deepEqual(sent?.json, {
        number: SIGNAL_NUMBER,
        recipients: [ALICE],
        message: "**done**",
        text_mode: "normal",
        base64_attachments: [
          `data:text/plain;filename=notes.txt;base64,${Buffer.from("hello file").toString("base64")}`,
        ],
      });
      await a.send(GROUP_ID, { text: "to the group" }, ctl.signal);
      assert.deepEqual(fake.calls.at(-1)?.json?.recipients, [GROUP_ID]);
      fake.rateLimits = 1;
      await assert.rejects(
        a.send(ALICE, { text: "x" }, ctl.signal),
        (e) => e instanceof RetryAfterError && e.retryAfterMs === 3000,
      );
      await assert.rejects(a.edit({ chatId: ALICE, id: ref.id }, { text: "y" }, ctl.signal), BridgeError);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("limits: 2,000 characters, no edits, no buttons, so approval cards go out as their approve N / deny N line", () => {
  assert.equal(SIGNAL_LIMITS.textLength, 2000);
  assert.equal(SIGNAL_LIMITS.canEdit, false);
  assert.equal(SIGNAL_LIMITS.buttons, 0);
  const card = {
    text: "Run `ls`?\nReply approve 1 or deny 1.",
    buttons: [
      { label: "Approve", payload: "a1" },
      { label: "Deny", payload: "d1" },
    ],
  };
  assert.deepEqual(fitButtons(card, SIGNAL_LIMITS), { text: card.text });
});

test("typing: an allowed person's message starts the indicator, refreshed until the reply is sent", async () => {
  await withSignal(async (fake) => {
    const { a, ctl, s, done } = await open(fake, { typingRefreshMs: 20, typingMaxMs: 5000 });
    const typing = () => fake.calls.filter((c) => c.path.startsWith("/v1/typing-indicator/"));
    s.send(
      envelope({ sourceNumber: "+15559999999", timestamp: 1, dataMessage: { timestamp: 1, message: "stranger" } }),
    );
    s.send(envelope({ sourceNumber: ALICE, timestamp: 2, dataMessage: { timestamp: 2, message: "hi" } }));
    await waitFor(() => typing().filter((c) => c.method === "PUT").length >= 2, "a refreshed typing indicator");
    assert.ok(
      typing().every((c) => c.json?.recipient === ALICE),
      "never shown to someone not allowed",
    );
    await a.send(ALICE, { text: "reply" }, ctl.signal);
    await waitFor(() => typing().some((c) => c.method === "DELETE"), "typing stopped");
    const after = typing().length;
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(typing().length, after, "no refresh after the reply");
    ctl.abort();
    await done;
  });
});

test("chatInfo names groups from /v1/groups; download fetches attachments; abort ends the connection promptly", async () => {
  await withSignal(async (fake) => {
    fake.groups = [{ id: GROUP_ID, internal_id: GROUP_INTERNAL, name: "Family" }];
    const { a, ctl, s, done } = await open(fake);
    const sig = new AbortController().signal;
    assert.deepEqual(await a.chatInfo?.(GROUP_ID, sig), { name: "Family" });
    assert.deepEqual(await a.chatInfo?.(ALICE, sig), {});
    await assert.rejects(a.chatInfo?.("group.other", sig) ?? Promise.resolve(), /isn't in that Signal group/);
    const bytes = await a.download?.({ id: "abc.png", name: "cat.png", size: 1 }, sig);
    assert.equal(Buffer.from(bytes ?? []).toString(), "contents of abc.png");
    await assert.rejects(a.download?.({ id: "missing", name: "x", size: 1 }, sig) ?? Promise.resolve(), /404/);
    const t = Date.now();
    ctl.abort();
    await done;
    assert.ok(Date.now() - t < 1000);
    await waitFor(() => s.closed, "socket closed");
  });
});

test("the server closing the socket ends connect so the core reconnects; a refused socket is an error", async () => {
  await withSignal(async (fake) => {
    const { s, done } = await open(fake);
    s.close();
    await done;
    const wrong = signalFactory().create(
      { ...bridge(fake.url), config: { serverUrl: fake.url, number: "+15550002222" } },
      {},
    );
    await assert.rejects(
      wrong.connect(new AbortController().signal, () => {}),
      /Couldn't reach/,
    );
  });
});
