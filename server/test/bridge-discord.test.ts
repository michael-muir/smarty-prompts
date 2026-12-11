// Discord bridge (#324): gateway identify, heartbeat, resume and close codes, event mapping, buttons, REST posts,
// edits, files, rate limits and abort, against a fake Discord. Offline.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BridgeAuthError, BridgeError, RetryAfterError } from "../src/bridges/adapter.ts";
import { DISCORD_INTENTS, discordFactory, toInbound, toPayload } from "../src/bridges/discord.ts";
import type { Bridge, BridgeEvent } from "../src/types.ts";
import { DISCORD_TOKEN, FakeDiscord } from "./fakes/discord.ts";

const BRIDGE: Bridge = {
  id: "b1",
  ownerId: null,
  visibility: "private",
  kind: "discord",
  name: "Discord",
  secretRefs: ["botToken"],
  allow: [],
  links: [],
  createdAt: 0,
};

async function waitFor(check: () => boolean, what: string, ms = 3000): Promise<void> {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

async function withDiscord(run: (fake: FakeDiscord) => Promise<void>): Promise<void> {
  const fake = new FakeDiscord();
  await fake.start();
  try {
    await run(fake);
  } finally {
    await fake.close();
  }
}

function adapter(fake: FakeDiscord, token = DISCORD_TOKEN) {
  return discordFactory({ api: fake.api, random: () => 0 }).create(BRIDGE, { botToken: token });
}

/** Opens a connection and waits for it to be ready. */
async function open(fake: FakeDiscord, a = adapter(fake)) {
  const ctl = new AbortController();
  const events: BridgeEvent[] = [];
  const socket = fake.nextSocket();
  const done = a.connect(ctl.signal, (e) => events.push(e));
  const s = await socket;
  await waitFor(() => events.some((e) => e.kind === "ready"), "ready");
  return { a, ctl, events, s, done };
}

test("check: the token is checked with Discord; a refused one is BridgeAuthError", async () => {
  await withDiscord(async (fake) => {
    const f = discordFactory({ api: fake.api });
    assert.deepEqual(await f.check({ botToken: DISCORD_TOKEN }, AbortSignal.timeout(2000)), { account: "@smarty" });
    await assert.rejects(f.check({ botToken: "wrong" }, AbortSignal.timeout(2000)), BridgeAuthError);
    assert.deepEqual(f.secretNames, ["botToken"]);
  });
});

test("connect identifies with the message-content intent, heartbeats, and maps messages, edits and deletes", async () => {
  await withDiscord(async (fake) => {
    fake.heartbeatInterval = 30;
    const { ctl, events, s, done } = await open(fake);
    assert.ok(s.path.startsWith("/gw/?v=10&encoding=json"));
    const identify = s.received.find((m) => m.op === 2);
    assert.ok(identify);
    const d = identify.d as { token: string; intents: number };
    assert.equal(d.token, DISCORD_TOKEN);
    assert.equal(d.intents, DISCORD_INTENTS);
    assert.ok(d.intents & (1 << 15), "message content");
    await waitFor(() => s.received.filter((m) => m.op === 1).length >= 2, "heartbeats");

    const author = { id: "42", username: "ada", global_name: "Ada" };
    fake.dispatch(s, "MESSAGE_CREATE", {
      id: "100",
      channel_id: "c1",
      author,
      content: "hi <@777> and <@!999>",
      mentions: [{ id: "777", username: "nova", global_name: "Nova" }],
      attachments: [{ id: "a1", filename: "plan.pdf", size: 1234, content_type: "application/pdf" }],
      timestamp: "2026-12-08T10:00:00.000Z",
    });
    // The bot's own message, and an embed unfurl (no edited_timestamp), are left out.
    fake.dispatch(s, "MESSAGE_CREATE", { id: "101", channel_id: "c1", author: { id: "999" }, content: "mine" });
    fake.dispatch(s, "MESSAGE_UPDATE", { id: "100", channel_id: "c1", author, content: "hi", embeds: [] });
    fake.dispatch(s, "MESSAGE_UPDATE", {
      id: "100",
      channel_id: "c1",
      author,
      content: "hello",
      edited_timestamp: "2026-12-08T10:01:00.000Z",
    });
    fake.dispatch(s, "MESSAGE_DELETE", { id: "100", channel_id: "c1" });
    await waitFor(() => events.length >= 4, "events");
    const [, message, edit, del] = events;
    assert.deepEqual(message, {
      kind: "message",
      id: "100",
      chatId: "c1",
      userId: "42",
      userName: "Ada",
      text: "hi @Nova and <@!999>",
      files: [{ id: "a1", name: "plan.pdf", size: 1234, contentType: "application/pdf" }],
      at: Date.parse("2026-12-08T10:00:00.000Z"),
    });
    assert.equal(edit?.kind, "edit");
    assert.equal(edit?.kind === "edit" && edit.id, "100@2026-12-08T10:01:00.000Z");
    assert.equal(edit?.kind === "edit" && edit.text, "hello");
    assert.equal(del?.kind, "delete");
    assert.equal(events.length, 4);
    ctl.abort();
    await done;
  });
});

test("a button press becomes a button event and is acknowledged within Discord's 3 s", async () => {
  await withDiscord(async (fake) => {
    const { ctl, events, s, done } = await open(fake);
    fake.dispatch(s, "INTERACTION_CREATE", {
      id: "i1",
      token: "itok",
      type: 3,
      channel_id: "c1",
      member: { user: { id: "42" } },
      data: { custom_id: "ap1", component_type: 2 },
      message: { id: "m9" },
    });
    await waitFor(() => fake.calls.some((c) => c.path === "/interactions/i1/itok/callback"), "ack");
    const ack = fake.calls.find((c) => c.path === "/interactions/i1/itok/callback");
    assert.deepEqual(ack?.json, { type: 6 });
    const press = events.find((e) => e.kind === "button");
    assert.ok(press && press.kind === "button");
    assert.equal(press.userId, "42");
    assert.equal(press.payload, "ap1");
    assert.deepEqual(press.message, { chatId: "c1", id: "m9" });
    ctl.abort();
    await done;
  });
});

test("send and edit post text with buttons as components, never pinging anyone; threads are channels", async () => {
  await withDiscord(async (fake) => {
    const a = adapter(fake);
    const signal = AbortSignal.timeout(2000);
    const ref = await a.send(
      "c1",
      {
        text: "Run this?",
        buttons: [
          { label: "Approve", payload: "ap1", style: "primary" },
          { label: "Deny", payload: "dn1", style: "danger" },
          { label: "Later", payload: "lt1" },
        ],
      },
      signal,
    );
    assert.deepEqual(ref, { chatId: "c1", id: "m1" });
    const post = fake.calls.find((c) => c.method === "POST");
    assert.equal(post?.path, "/channels/c1/messages");
    assert.deepEqual(post?.json, {
      content: "Run this?",
      components: [
        {
          type: 1,
          components: [
            { type: 2, style: 1, label: "Approve", custom_id: "ap1" },
            { type: 2, style: 4, label: "Deny", custom_id: "dn1" },
            { type: 2, style: 2, label: "Later", custom_id: "lt1" },
          ],
        },
      ],
      allowed_mentions: { parse: [] },
    });
    await a.edit(ref, { text: "Approved" }, signal);
    const patch = fake.calls.find((c) => c.method === "PATCH");
    assert.equal(patch?.path, "/channels/c1/messages/m1");
    assert.deepEqual(patch?.json, { content: "Approved", components: [], allowed_mentions: { parse: [] } });
    const inThread = await a.send("c1", { text: "in a thread", replyThread: "t5" }, signal);
    assert.deepEqual(inThread, { chatId: "t5", id: "m2" });
    // Twelve buttons make three rows.
    const many = toPayload({
      text: "x",
      buttons: Array.from({ length: 12 }, (_, i) => ({ label: `${i}`, payload: `${i}` })),
    });
    assert.equal((many.components as unknown[]).length, 3);
  });
});

test("files upload as multipart within Discord's limit; a larger one is refused", async () => {
  const dir = mkdtempSync(join(tmpdir(), "discord-"));
  try {
    await withDiscord(async (fake) => {
      const a = adapter(fake);
      const small = join(dir, "notes.txt");
      writeFileSync(small, "hello");
      await a.send("c1", { text: "here", files: [{ name: "notes.txt", path: small }] }, AbortSignal.timeout(2000));
      const post = fake.calls.find((c) => c.method === "POST");
      assert.deepEqual(post?.files, [{ field: "files[0]", name: "notes.txt", size: 5 }]);
      assert.deepEqual(post?.json?.attachments, [{ id: 0, filename: "notes.txt" }]);
      const big = join(dir, "big.bin");
      writeFileSync(big, Buffer.alloc(a.limits.fileBytes + 1));
      await assert.rejects(
        a.send("c1", { text: "", files: [{ name: "big.bin", path: big }] }, AbortSignal.timeout(2000)),
        (err: unknown) => err instanceof BridgeError && /larger than Discord allows/.test(err.message),
      );
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("download fetches an attachment seen in a message from its CDN address, without the token", async () => {
  await withDiscord(async (fake) => {
    const { a, ctl, events, s, done } = await open(fake);
    fake.dispatch(s, "MESSAGE_CREATE", {
      id: "300",
      channel_id: "c1",
      author: { id: "42" },
      content: "see",
      attachments: [
        { id: "a9", filename: "n.txt", size: 3, url: `${fake.api.replace(/\/api\/v10$/, "")}/attachments/a9/n.txt` },
      ],
    });
    await waitFor(() => events.some((e) => e.kind === "message"), "the message");
    assert.ok(a.download);
    const bytes = await a.download({ id: "a9", name: "n.txt", size: 3 }, AbortSignal.timeout(2000));
    assert.equal(Buffer.from(bytes).toString(), "contents of /attachments/a9/n.txt");
    await assert.rejects(a.download({ id: "zz", name: "x", size: 1 }, AbortSignal.timeout(2000)), BridgeError);
    ctl.abort();
    await done;
  });
});

test("a 429 is RetryAfterError, a refused token BridgeAuthError, an empty bucket waits before the next call", async () => {
  await withDiscord(async (fake) => {
    const a = adapter(fake);
    const signal = AbortSignal.timeout(3000);
    fake.rateLimits.push(2.5);
    await assert.rejects(
      a.send("c1", { text: "x" }, signal),
      (err: unknown) => err instanceof RetryAfterError && err.retryAfterMs === 2500,
    );
    await assert.rejects(adapter(fake, "bad").send("c1", { text: "x" }, signal), BridgeAuthError);
    await assert.rejects(a.send("missing", { text: "x" }, signal), BridgeError);

    fake.bucketResetAfter = 0.2;
    await a.send("c1", { text: "one" }, signal);
    fake.bucketResetAfter = undefined;
    const started = Date.now();
    await a.send("c1", { text: "two" }, signal);
    assert.ok(Date.now() - started >= 150, "waited for the bucket");
    // Another channel's bucket isn't held up.
    const other = Date.now();
    fake.bucketResetAfter = 0.2;
    await a.send("c2", { text: "a" }, signal);
    fake.bucketResetAfter = undefined;
    await a.send("c3", { text: "b" }, signal);
    assert.ok(Date.now() - other < 150);
  });
});

test("a reconnect request ends the connection; the next one resumes with the session and sequence", async () => {
  await withDiscord(async (fake) => {
    const { a, events, s, done, ctl } = await open(fake);
    fake.dispatch(s, "MESSAGE_CREATE", { id: "1", channel_id: "c1", author: { id: "42" }, content: "a" });
    await waitFor(() => events.length >= 2, "message");
    s.send({ op: 7, d: null });
    await done;

    const again = fake.nextSocket();
    const events2: BridgeEvent[] = [];
    const done2 = a.connect(ctl.signal, (e) => events2.push(e));
    const s2 = await again;
    assert.ok(s2.path.startsWith("/resume/"));
    await waitFor(() => events2.some((e) => e.kind === "ready"), "resumed");
    const resume = s2.received.find((m) => m.op === 6);
    assert.deepEqual(resume?.d, { token: DISCORD_TOKEN, session_id: "sess-1", seq: 2 });
    assert.equal(s2.received.filter((m) => m.op === 2).length, 0, "no new identify");

    // A session Discord won't resume starts over with identify.
    s2.send({ op: 9, d: false });
    await done2;
    const third = fake.nextSocket();
    const done3 = a.connect(ctl.signal, () => {});
    const s3 = await third;
    assert.ok(s3.path.startsWith("/gw/"));
    await waitFor(() => s3.received.some((m) => m.op === 2), "identify");
    ctl.abort();
    await done3;
  });
});

test("close codes: a refused token stops with BridgeAuthError, a missing intent says what to turn on", async () => {
  await withDiscord(async (fake) => {
    const first = await open(fake);
    first.s.close(4014);
    await assert.rejects(
      first.done,
      (err: unknown) => err instanceof BridgeError && /Message Content intent/.test(err.message),
    );
    const second = await open(fake, adapter(fake));
    second.s.close(4004);
    await assert.rejects(second.done, BridgeAuthError);
    const third = await open(fake);
    third.s.close(1001);
    await third.done;
  });
});

test("a connection with no heartbeat acks is treated as dead, and abort stops at once", async () => {
  await withDiscord(async (fake) => {
    fake.heartbeatInterval = 30;
    fake.ackHeartbeats = false;
    const { done } = await open(fake);
    await done;

    fake.ackHeartbeats = true;
    fake.heartbeatInterval = 60_000;
    const { ctl, done: done2 } = await open(fake);
    const started = Date.now();
    ctl.abort();
    await done2;
    assert.ok(Date.now() - started < 500);
    const aborted = new AbortController();
    aborted.abort();
    await adapter(fake).connect(aborted.signal, () => assert.fail("no events"));
  });
});

test("toInbound leaves out what isn't a person's message", () => {
  assert.equal(toInbound("TYPING_START", { id: "1", channel_id: "c" }, "9"), undefined);
  assert.equal(toInbound("MESSAGE_CREATE", { id: "1", channel_id: "c", author: { id: "9" } }, "9"), undefined);
});
