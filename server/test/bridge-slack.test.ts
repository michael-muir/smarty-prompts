// Slack bridge (#322): Socket Mode events and acks, replies, buttons, files, rate limits, auth and abort, against
// a fake Slack. Offline.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BridgeAuthError, BridgeError, RetryAfterError } from "../src/bridges/adapter.ts";
import { BridgeManager, type Delivery } from "../src/bridges/manager.ts";
import { SlackAdapter, slackFactory, slackInbound } from "../src/bridges/slack.ts";
import { BridgeStore } from "../src/bridges/store.ts";
import { MemorySecretStore } from "../src/secrets.ts";
import type { BridgeEvent } from "../src/types.ts";
import { APP_TOKEN, BOT_TOKEN, type FakeSlack, startFakeSlack } from "./fakes/slack.ts";

const SECRETS = { botToken: BOT_TOKEN, appToken: APP_TOKEN };

async function waitFor(check: () => boolean, what: string, ms = 3000): Promise<void> {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

async function withSlack(fn: (slack: FakeSlack) => Promise<void>): Promise<void> {
  const slack = await startFakeSlack();
  try {
    await fn(slack);
  } finally {
    await slack.close();
  }
}

const messageEnvelope = (id: string, event: Record<string, unknown>) => ({
  envelope_id: id,
  type: "events_api",
  payload: { event },
});

/** Connects an adapter and collects its events until `stop`. */
function connected(slack: FakeSlack) {
  const adapter = new SlackAdapter(SECRETS, { apiBase: slack.apiBase });
  const controller = new AbortController();
  const events: BridgeEvent[] = [];
  const done = adapter.connect(controller.signal, (e) => events.push(e));
  return { adapter, controller, events, done };
}

test("check: the bot and app tokens are accepted and the account named; a refused token is an auth error", async () => {
  await withSlack(async (slack) => {
    const factory = slackFactory({ apiBase: slack.apiBase });
    assert.deepEqual(factory.secretNames, ["botToken", "appToken"]);
    const signal = new AbortController().signal;
    assert.deepEqual(await factory.check(SECRETS, signal), { account: "@smarty (Acme)" });
    await assert.rejects(factory.check({ ...SECRETS, botToken: "xoxb-wrong" }, signal), BridgeAuthError);
    await assert.rejects(factory.check({ ...SECRETS, appToken: "xapp-wrong" }, signal), BridgeAuthError);
    await assert.rejects(factory.check({ botToken: BOT_TOKEN }, signal), BridgeAuthError);
  });
});

test("Socket Mode: hello is ready, every envelope is acknowledged, messages, edits, deletes and buttons map", async () => {
  await withSlack(async (slack) => {
    const { controller, events, done } = connected(slack);
    await slack.socketOpened(1);
    await waitFor(() => events.length === 1, "ready");
    assert.deepEqual(events[0], { kind: "ready" });
    assert.equal(slack.calls[0]?.token, APP_TOKEN, "the socket address is asked for with the app token");

    slack.push(
      messageEnvelope("e1", {
        type: "message",
        channel: "C1",
        user: "U1",
        text: "hi <@UBOT>",
        ts: "1700000001.000100",
        thread_ts: "1700000000.000001",
        files: [{ id: "F9", name: "a.png", size: 12, mimetype: "image/png" }],
      }),
    );
    slack.push(messageEnvelope("e2", { type: "message", channel: "C1", bot_id: "B1", text: "mine", ts: "2.0" }));
    slack.push(
      messageEnvelope("e3", {
        type: "message",
        subtype: "message_changed",
        channel: "C1",
        message: { user: "U1", text: "hello", ts: "1700000001.000100", edited: { ts: "1700000005.000000" } },
        previous_message: { user: "U1", text: "hi" },
      }),
    );
    slack.push(
      messageEnvelope("e4", {
        type: "message",
        subtype: "message_deleted",
        channel: "C1",
        deleted_ts: "1700000001.000100",
        ts: "1700000006.000000",
        previous_message: { user: "U1", text: "hello" },
      }),
    );
    slack.push({
      envelope_id: "e5",
      type: "interactive",
      payload: {
        type: "block_actions",
        trigger_id: "T1",
        user: { id: "U1" },
        channel: { id: "C1" },
        message: { ts: "1700000002.000200" },
        actions: [{ action_id: "ap1", value: "ap1", action_ts: "1700000007.000000" }],
      },
    });
    slack.push(messageEnvelope("e6", { type: "message", subtype: "channel_join", channel: "C1", user: "U2", ts: "3" }));
    await waitFor(() => slack.acks.length === 6, "six acks");
    assert.deepEqual(slack.acks, ["e1", "e2", "e3", "e4", "e5", "e6"]);
    await waitFor(() => events.length === 5, "four events after ready");
    assert.deepEqual(events.slice(1), [
      {
        kind: "message",
        id: "1700000001.000100",
        chatId: "C1",
        userId: "U1",
        text: "hi <@UBOT>",
        files: [{ id: "F9", name: "a.png", size: 12, contentType: "image/png" }],
        replyThread: "1700000000.000001",
        at: 1700000001000,
      },
      {
        kind: "edit",
        id: "1700000001.000100@1700000005.000000",
        messageId: "1700000001.000100",
        chatId: "C1",
        userId: "U1",
        text: "hello",
        at: 1700000005000,
      },
      {
        kind: "delete",
        id: "1700000001.000100@deleted",
        messageId: "1700000001.000100",
        chatId: "C1",
        userId: "U1",
        at: 1700000006000,
      },
      {
        kind: "button",
        id: "T1:1700000007.000000",
        chatId: "C1",
        userId: "U1",
        payload: "ap1",
        message: { chatId: "C1", id: "1700000002.000200" },
        at: 1700000007000,
      },
    ]);
    controller.abort();
    await done;
  });
});

test("edits of the bridge's own messages and unfurls are not edits", () => {
  const changed = (message: Record<string, unknown>, prev: Record<string, unknown>) =>
    slackInbound("events_api", {
      event: { type: "message", subtype: "message_changed", channel: "C1", message, previous_message: prev },
    });
  assert.deepEqual(changed({ bot_id: "B1", text: "streamed", ts: "1.0", user: "UBOT" }, { text: "stre" }), []);
  assert.deepEqual(changed({ user: "U1", text: "same", ts: "1.0" }, { user: "U1", text: "same" }), []);
});

test("a disconnect message ends the connection so the core opens a new one; a dropped socket is an error", async () => {
  await withSlack(async (slack) => {
    const first = connected(slack);
    await slack.socketOpened(1);
    slack.push({ type: "disconnect", reason: "refresh_requested" });
    await first.done;

    const second = connected(slack);
    await slack.socketOpened(2);
    await waitFor(() => second.events.length === 1, "ready again");
    slack.drop();
    await assert.rejects(second.done, BridgeError);
  });
});

test("abort closes the socket promptly, and an abort while asking for the address resolves too", async () => {
  await withSlack(async (slack) => {
    const { controller, done } = connected(slack);
    await slack.socketOpened(1);
    const started = Date.now();
    controller.abort();
    await done;
    await slack.closed();
    assert.ok(Date.now() - started < 1000);

    const early = new AbortController();
    early.abort();
    await new SlackAdapter(SECRETS, { apiBase: slack.apiBase }).connect(early.signal, () => {});
  });
});

test("a refused app token stops the bridge; a rate limit on the address is a retry-after", async () => {
  await withSlack(async (slack) => {
    const signal = new AbortController().signal;
    const bad = new SlackAdapter({ ...SECRETS, appToken: "xapp-wrong" }, { apiBase: slack.apiBase });
    await assert.rejects(
      bad.connect(signal, () => {}),
      BridgeAuthError,
    );
    slack.rateLimit("apps.connections.open", 7);
    const err = await new SlackAdapter(SECRETS, { apiBase: slack.apiBase })
      .connect(signal, () => {})
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    assert.ok(err instanceof RetryAfterError);
    assert.equal(err.retryAfterMs, 7000);
  });
});

test("send posts escaped text in its thread with Block Kit buttons; edit replaces the text and drops the buttons", async () => {
  await withSlack(async (slack) => {
    const adapter = new SlackAdapter(SECRETS, { apiBase: slack.apiBase });
    const signal = new AbortController().signal;
    const ref = await adapter.send(
      "C1",
      {
        text: "Run `rm`? <x> & y",
        replyThread: "1700000000.000001",
        buttons: [
          { label: "Approve", payload: "ap1", style: "primary" },
          { label: "Deny", payload: "dn1", style: "danger" },
        ],
      },
      signal,
    );
    assert.deepEqual(ref, { chatId: "C1", id: "1700000000.000001" });
    const post = slack.calls.find((c) => c.method === "chat.postMessage");
    assert.equal(post?.token, BOT_TOKEN);
    assert.equal(post?.params.text, "Run `rm`? &lt;x&gt; &amp; y");
    assert.equal(post?.params.thread_ts, "1700000000.000001");
    const blocks = JSON.parse(post?.params.blocks ?? "[]");
    assert.equal(blocks[0].text.text, "Run `rm`? &lt;x&gt; &amp; y");
    assert.deepEqual(blocks[1], {
      type: "actions",
      elements: [
        {
          type: "button",
          text: { type: "plain_text", text: "Approve" },
          action_id: "ap1",
          value: "ap1",
          style: "primary",
        },
        { type: "button", text: { type: "plain_text", text: "Deny" }, action_id: "dn1", value: "dn1", style: "danger" },
      ],
    });

    await adapter.edit(ref, { text: "Approved." }, signal);
    const update = slack.calls.find((c) => c.method === "chat.update");
    assert.deepEqual(update?.params, { channel: "C1", ts: ref.id, text: "Approved.", blocks: "[]" });

    await adapter.send("C1", { text: "plain" }, signal);
    assert.equal(slack.calls.at(-1)?.params.blocks, undefined, "no blocks without buttons");
  });
});

test("markup: replies go out as mrkdwn and what people write comes in as Markdown", async () => {
  await withSlack(async (slack) => {
    const adapter = new SlackAdapter(SECRETS, { apiBase: slack.apiBase });
    await adapter.send("C1", { text: "**Done** see [docs](https://x.test) & `a<b`" }, new AbortController().signal);
    assert.equal(slack.calls.at(-1)?.params.text, "*Done* see <https://x.test|docs> &amp; `a<b`");
  });
  const [m] = slackInbound("events_api", {
    event: { type: "message", channel: "C1", user: "U1", ts: "1.0", text: "see <https://x.test|docs> &amp; a &lt; b" },
  });
  assert.equal(m?.kind === "message" ? m.text : "", "see [docs](https://x.test) & a < b");
});

test("download fetches an inbound file through files.info with the bot token", async () => {
  await withSlack(async (slack) => {
    const adapter = new SlackAdapter(SECRETS, { apiBase: slack.apiBase });
    const bytes = await adapter.download({ id: "F9", name: "a.txt", size: 13 }, new AbortController().signal);
    assert.equal(Buffer.from(bytes).toString(), "contents of F9");
    assert.equal(slack.calls.at(-1)?.method, "files.info");
  });
});

test("send and edit map 429 to retry-after and a revoked token to an auth error", async () => {
  await withSlack(async (slack) => {
    const adapter = new SlackAdapter(SECRETS, { apiBase: slack.apiBase });
    const signal = new AbortController().signal;
    slack.rateLimit("chat.postMessage", 3);
    await assert.rejects(adapter.send("C1", { text: "x" }, signal), (e: unknown) => {
      return e instanceof RetryAfterError && e.retryAfterMs === 3000;
    });
    slack.rateLimit("chat.update", 2);
    await assert.rejects(adapter.edit({ chatId: "C1", id: "1.0" }, { text: "x" }, signal), RetryAfterError);
    slack.failWith("chat.postMessage", "token_revoked");
    await assert.rejects(adapter.send("C1", { text: "x" }, signal), BridgeAuthError);
    slack.failWith("chat.postMessage", "channel_not_found");
    await assert.rejects(adapter.send("C1", { text: "x" }, signal), (e: unknown) => {
      return e instanceof BridgeError && !(e instanceof BridgeAuthError) && !e.message.includes(BOT_TOKEN);
    });
  });
});

test("files are uploaded after the text, in its thread; a file over the limit is refused before posting", async () => {
  const dir = mkdtempSync(join(tmpdir(), "slack-files-"));
  try {
    await withSlack(async (slack) => {
      const path = join(dir, "report.txt");
      writeFileSync(path, "hello file");
      const adapter = new SlackAdapter(SECRETS, { apiBase: slack.apiBase });
      const signal = new AbortController().signal;
      await adapter.send("C1", { text: "Here", files: [{ name: "report.txt", path }], replyThread: "9.0" }, signal);
      const methods = slack.calls.map((c) => c.method);
      assert.deepEqual(methods, ["chat.postMessage", "files.getUploadURLExternal", "files.completeUploadExternal"]);
      assert.deepEqual(slack.calls[1]?.params, { filename: "report.txt", length: "10" });
      assert.equal(slack.uploads.get("F1")?.toString(), "hello file");
      assert.deepEqual(slack.calls[2]?.params, {
        files: JSON.stringify([{ id: "F1", title: "report.txt" }]),
        channel_id: "C1",
        thread_ts: "9.0",
      });

      const big = join(dir, "big.bin");
      writeFileSync(big, Buffer.alloc(adapter.limits.fileBytes + 1));
      const before = slack.calls.length;
      await assert.rejects(
        adapter.send("C1", { text: "x", files: [{ name: "big.bin", path: big }] }, signal),
        /too big/,
      );
      assert.equal(slack.calls.length, before, "nothing posted");
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("through the core: an allowed person's message reaches the linked bot and the reply is posted to Slack", async () => {
  const dir = mkdtempSync(join(tmpdir(), "slack-core-"));
  await withSlack(async (slack) => {
    const store = new BridgeStore(dir, new MemorySecretStore());
    const delivered: Delivery[] = [];
    const manager = new BridgeManager({
      store,
      factories: [slackFactory({ apiBase: slack.apiBase })],
      sink: {
        visibleBots: () => [{ id: "nova", name: "Nova" }],
        message: async (d) => {
          delivered.push(d);
          await d.reply.send({ text: "On it." });
        },
      },
      backoff: { minMs: 5, maxMs: 20, random: () => 0 },
    });
    try {
      const signal = new AbortController().signal;
      const bridge = await manager.add({ kind: "slack", name: "Work", secrets: SECRETS, allow: ["U1"] }, null, signal);
      store.link(bridge.id, { chatId: "C1", botId: "nova" });
      manager.start(bridge.id);
      await slack.socketOpened(1);
      await waitFor(() => manager.status(bridge.id).state === "connected", "connected");
      slack.push(messageEnvelope("e1", { type: "message", channel: "C1", user: "U1", text: "hello", ts: "5.0" }));
      // Slack sends an unacknowledged envelope again; the core drops the repeat.
      slack.push(messageEnvelope("e1", { type: "message", channel: "C1", user: "U1", text: "hello", ts: "5.0" }));
      await waitFor(() => slack.calls.some((c) => c.method === "chat.postMessage"), "the reply");
      assert.equal(delivered.length, 1);
      assert.equal(delivered[0]?.target.botId, "nova");
      assert.equal(slack.calls.find((c) => c.method === "chat.postMessage")?.params.text, "On it.");
      assert.ok(!JSON.stringify(manager.view(bridge)).includes(BOT_TOKEN));
    } finally {
      await manager.stopAll();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
