// Telegram bridge (#323): long polling with offsets, resume, replies, inline buttons, files, retry_after, auth and
// abort, against a fake Bot API. Offline.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BridgeAuthError, BridgeError, RetryAfterError } from "../src/bridges/adapter.ts";
import { BridgeManager, type Delivery } from "../src/bridges/manager.ts";
import { BridgeStore } from "../src/bridges/store.ts";
import { TelegramAdapter, telegramFactory, telegramInbound } from "../src/bridges/telegram.ts";
import { MemorySecretStore } from "../src/secrets.ts";
import type { BridgeEvent } from "../src/types.ts";
import { type FakeTelegram, startFakeTelegram, TG_TOKEN } from "./fakes/telegram.ts";

const SECRETS = { botToken: TG_TOKEN };

async function waitFor(check: () => boolean, what: string, ms = 3000): Promise<void> {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

async function withTelegram(fn: (tg: FakeTelegram) => Promise<void>): Promise<void> {
  const tg = await startFakeTelegram();
  try {
    await fn(tg);
  } finally {
    await tg.close();
  }
}

const user = { id: 42, is_bot: false, first_name: "Ann", username: "ann" };
const group = { id: -1001, type: "supergroup", title: "Team" };
const message = (id: number, text: string, extra: Record<string, unknown> = {}) => ({
  message: { message_id: id, from: user, chat: group, date: 1_700_000_000, text, ...extra },
});

function polling(tg: FakeTelegram, adapter = new TelegramAdapter(SECRETS, { apiBase: tg.apiBase, pollSeconds: 5 })) {
  const controller = new AbortController();
  const events: BridgeEvent[] = [];
  const done = adapter.connect(controller.signal, (e) => events.push(e));
  return { adapter, controller, events, done };
}

test("check: the token is accepted and the bot named; a refused token is an auth error", async () => {
  await withTelegram(async (tg) => {
    const factory = telegramFactory({ apiBase: tg.apiBase });
    assert.deepEqual(factory.secretNames, ["botToken"]);
    const signal = new AbortController().signal;
    assert.deepEqual(await factory.check(SECRETS, signal), { account: "@smarty_bot" });
    await assert.rejects(factory.check({ botToken: "1:wrong" }, signal), BridgeAuthError);
    await assert.rejects(factory.check({}, signal), BridgeAuthError);
  });
});

test("long polling: ready after the first poll, then messages, edits and button presses map, in order", async () => {
  await withTelegram(async (tg) => {
    const { controller, events, done } = polling(tg);
    await waitFor(() => events.length === 1 && tg.waiting() === 1, "ready and a waiting poll");
    assert.deepEqual(events[0], { kind: "ready" });
    assert.equal(tg.calls[0]?.body.timeout, 0, "the first poll returns at once");
    assert.equal(tg.calls[1]?.body.timeout, 5);

    tg.update(
      message(7, "", {
        caption: "look",
        is_topic_message: true,
        message_thread_id: 3,
        photo: [
          { file_id: "small", file_size: 10 },
          { file_id: "big", file_size: 900 },
        ],
      }),
    );
    tg.update({ message: { message_id: 8, from: { id: 9, is_bot: true }, chat: group, date: 1, text: "bot" } });
    tg.update({
      edited_message: { message_id: 7, from: user, chat: group, date: 1, edit_date: 1_700_000_100, text: "x" },
    });
    tg.update({
      callback_query: { id: "cb1", from: user, data: "ap1", message: { message_id: 200, chat: group } },
    });
    await waitFor(() => events.length === 4, "three events");
    assert.deepEqual(events.slice(1), [
      {
        kind: "message",
        id: "7",
        chatId: "-1001",
        userId: "42",
        userName: "ann",
        chatName: "Team",
        text: "look",
        files: [{ id: "big", name: "photo.jpg", size: 900, contentType: "image/jpeg" }],
        replyThread: "3",
        at: 1_700_000_000_000,
      },
      {
        kind: "edit",
        id: "7@1700000100",
        messageId: "7",
        chatId: "-1001",
        userId: "42",
        text: "x",
        at: 1_700_000_100_000,
      },
      {
        kind: "button",
        id: "cb1",
        chatId: "-1001",
        userId: "42",
        payload: "ap1",
        message: { chatId: "-1001", id: "200" },
        at: (events[3] as { at: number }).at,
      },
    ]);
    await waitFor(() => tg.calls.some((c) => c.method === "answerCallbackQuery"), "the press answered");
    assert.equal(tg.calls.find((c) => c.method === "answerCallbackQuery")?.body.callback_query_id, "cb1");
    // The next poll confirms everything handed over.
    await waitFor(() => tg.pending() === 0, "updates confirmed");
    controller.abort();
    await done;
  });
});

test("service messages and bots are not people talking", () => {
  assert.deepEqual(telegramInbound({ message: { message_id: 1, from: user, chat: group, new_chat_members: [] } }), []);
  assert.deepEqual(
    telegramInbound({ message: { message_id: 1, from: { id: 5, is_bot: true }, chat: group, text: "x" } }),
    [],
  );
  assert.deepEqual(telegramInbound({ channel_post: { message_id: 1, chat: group, text: "x" } }), []);
});

test("resume: a new adapter starts after the confirmed updates, so nothing is handed over twice", async () => {
  await withTelegram(async (tg) => {
    tg.update(message(1, "one"));
    const first = polling(tg);
    await waitFor(() => first.events.length === 2 && tg.pending() === 0 && tg.waiting() === 1, "one, confirmed");
    assert.equal(first.adapter.position, 2);
    first.controller.abort();
    await first.done;

    tg.update(message(2, "two"));
    const second = polling(tg);
    await waitFor(() => second.events.length === 2, "two");
    assert.deepEqual(
      second.events.filter((e) => e.kind === "message").map((e) => (e.kind === "message" ? e.text : "")),
      ["two"],
    );
    second.controller.abort();
    await second.done;
  });
});

test("abort stops a waiting long poll at once", async () => {
  await withTelegram(async (tg) => {
    const { controller, done } = polling(tg, new TelegramAdapter(SECRETS, { apiBase: tg.apiBase, pollSeconds: 30 }));
    await waitFor(() => tg.waiting() === 1, "a waiting poll");
    const started = Date.now();
    controller.abort();
    await done;
    assert.ok(Date.now() - started < 1000);
    await waitFor(() => tg.waiting() === 0, "the poll closed");
  });
});

test("retry_after ends polling with a retry-after; a refused token and a conflict are said plainly", async () => {
  await withTelegram(async (tg) => {
    const signal = new AbortController().signal;
    const adapter = () => new TelegramAdapter(SECRETS, { apiBase: tg.apiBase, pollSeconds: 1 });
    tg.failWith("getUpdates", { code: 429, description: "Too Many Requests: retry after 5", retryAfter: 5 });
    const err = await adapter()
      .connect(signal, () => {})
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    assert.ok(err instanceof RetryAfterError);
    assert.equal(err.retryAfterMs, 5000);

    tg.failWith("getUpdates", { code: 409, description: "Conflict: terminated by other getUpdates request" });
    await assert.rejects(
      adapter().connect(signal, () => {}),
      (e: unknown) => {
        return e instanceof BridgeError && !(e instanceof BridgeAuthError) && /Another program/.test(e.message);
      },
    );
    const bad = new TelegramAdapter({ botToken: "1:wrong" }, { apiBase: tg.apiBase });
    await assert.rejects(
      bad.connect(signal, () => {}),
      BridgeAuthError,
    );
  });
});

test("send posts HTML-escaped text with an inline keyboard in its topic; edit replaces it and drops the buttons", async () => {
  await withTelegram(async (tg) => {
    const adapter = new TelegramAdapter(SECRETS, { apiBase: tg.apiBase });
    const signal = new AbortController().signal;
    const ref = await adapter.send(
      "-1001",
      {
        text: "Run <rm> & go?",
        replyThread: "3",
        buttons: [
          { label: "Approve", payload: "ap1", style: "primary" },
          { label: "Deny", payload: "dn1" },
        ],
      },
      signal,
    );
    assert.deepEqual(ref, { chatId: "-1001", id: "101" });
    assert.deepEqual(tg.calls.at(-1), {
      method: "sendMessage",
      body: {
        chat_id: "-1001",
        text: "Run &lt;rm&gt; &amp; go?",
        parse_mode: "HTML",
        message_thread_id: 3,
        reply_markup: {
          inline_keyboard: [
            [
              { text: "Approve", callback_data: "ap1" },
              { text: "Deny", callback_data: "dn1" },
            ],
          ],
        },
      },
    });
    await adapter.edit(ref, { text: "Approved." }, signal);
    assert.deepEqual(tg.calls.at(-1)?.body, {
      chat_id: "-1001",
      message_id: 101,
      text: "Approved.",
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: [] },
    });
    tg.failWith("editMessageText", { code: 400, description: "Bad Request: message is not modified" });
    await adapter.edit(ref, { text: "Approved." }, signal);
    await assert.rejects(
      adapter.send("-1001", { text: "x", buttons: [{ label: "y", payload: "p".repeat(65) }] }, signal),
      /too long/,
    );
  });
});

test("markup: replies go out as Telegram HTML", async () => {
  await withTelegram(async (tg) => {
    const adapter = new TelegramAdapter(SECRETS, { apiBase: tg.apiBase });
    await adapter.send("1", { text: "**Done** a<b `x<y`" }, new AbortController().signal);
    assert.equal(tg.calls.at(-1)?.body.text, "<b>Done</b> a&lt;b <code>x&lt;y</code>");
  });
});

test("download fetches an inbound file through getFile and the file address", async () => {
  await withTelegram(async (tg) => {
    const adapter = new TelegramAdapter(SECRETS, { apiBase: tg.apiBase });
    const bytes = await adapter.download({ id: "D7", name: "a.txt", size: 9 }, new AbortController().signal);
    assert.equal(Buffer.from(bytes).toString(), "contents of documents/D7.txt");
    assert.equal(tg.calls.at(-1)?.method, "getFile");
  });
});

test("send and edit map 429 to retry-after and a revoked token to an auth error, with no token in the message", async () => {
  await withTelegram(async (tg) => {
    const adapter = new TelegramAdapter(SECRETS, { apiBase: tg.apiBase });
    const signal = new AbortController().signal;
    tg.failWith("sendMessage", { code: 429, description: "Too Many Requests", retryAfter: 2 });
    await assert.rejects(adapter.send("1", { text: "x" }, signal), (e: unknown) => {
      return e instanceof RetryAfterError && e.retryAfterMs === 2000;
    });
    tg.failWith("editMessageText", { code: 429, description: "Too Many Requests", retryAfter: 1 });
    await assert.rejects(adapter.edit({ chatId: "1", id: "5" }, { text: "x" }, signal), RetryAfterError);
    tg.failWith("sendMessage", { code: 401, description: "Unauthorized" });
    await assert.rejects(adapter.send("1", { text: "x" }, signal), BridgeAuthError);
    tg.failWith("sendMessage", { code: 400, description: "Bad Request: chat not found" });
    await assert.rejects(adapter.send("1", { text: "x" }, signal), (e: unknown) => {
      return e instanceof BridgeError && /chat not found/.test(e.message) && !e.message.includes(TG_TOKEN);
    });
  });
});

test("files go after the text: images as photos, the rest as documents; one over the limit is refused first", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tg-files-"));
  try {
    await withTelegram(async (tg) => {
      const png = join(dir, "chart.png");
      const txt = join(dir, "notes.txt");
      writeFileSync(png, "PNGDATA");
      writeFileSync(txt, "some notes");
      const adapter = new TelegramAdapter(SECRETS, { apiBase: tg.apiBase });
      const signal = new AbortController().signal;
      await adapter.send(
        "-1001",
        {
          text: "Here",
          replyThread: "3",
          files: [
            { name: "chart.png", path: png },
            { name: "notes.txt", path: txt },
          ],
        },
        signal,
      );
      assert.deepEqual(
        tg.calls.map((c) => c.method),
        ["sendMessage", "sendPhoto", "sendDocument"],
      );
      assert.deepEqual(tg.calls[1]?.body, {
        chat_id: "-1001",
        message_thread_id: "3",
        photo: { name: "chart.png", size: 7, text: "PNGDATA" },
      });
      assert.deepEqual(tg.calls[2]?.body.document, { name: "notes.txt", size: 10, text: "some notes" });

      const big = join(dir, "big.bin");
      writeFileSync(big, Buffer.alloc(adapter.limits.fileBytes + 1));
      const before = tg.calls.length;
      await assert.rejects(
        adapter.send("1", { text: "x", files: [{ name: "big.bin", path: big }] }, signal),
        /too big/,
      );
      assert.equal(tg.calls.length, before, "nothing posted");
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("through the core: an allowed person's message reaches the linked bot once and the reply is posted", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tg-core-"));
  await withTelegram(async (tg) => {
    const store = new BridgeStore(dir, new MemorySecretStore());
    const delivered: Delivery[] = [];
    const manager = new BridgeManager({
      store,
      factories: [telegramFactory({ apiBase: tg.apiBase, pollSeconds: 5 })],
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
      const bridge = await manager.add({ kind: "telegram", name: "TG", secrets: SECRETS, allow: ["42"] }, null, signal);
      store.link(bridge.id, { chatId: "-1001", botId: "nova" });
      manager.start(bridge.id);
      await waitFor(() => manager.status(bridge.id).state === "connected", "connected");
      tg.update(message(1, "hello"));
      tg.update(message(2, "from a stranger", { from: { id: 99, is_bot: false, first_name: "X" } }));
      await waitFor(() => tg.calls.some((c) => c.method === "sendMessage"), "the reply");
      await waitFor(() => manager.status(bridge.id).dropped === 1, "the stranger dropped");
      assert.equal(delivered.length, 1);
      assert.equal(delivered[0]?.target.botId, "nova");
      assert.equal(tg.calls.find((c) => c.method === "sendMessage")?.body.text, "On it.");
      assert.ok(!JSON.stringify(manager.view(bridge)).includes(TG_TOKEN));
    } finally {
      await manager.stopAll();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
