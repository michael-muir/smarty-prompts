// Slack and Discord chat names (#356): each adapter's chatInfo against its offline fake.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BridgeAuthError, BridgeError, RetryAfterError } from "../src/bridges/adapter.ts";
import { discordFactory } from "../src/bridges/discord.ts";
import { groupDmName, SlackAdapter } from "../src/bridges/slack.ts";
import type { Bridge } from "../src/types.ts";
import { DISCORD_TOKEN, FakeDiscord } from "./fakes/discord.ts";
import { APP_TOKEN, BOT_TOKEN, type FakeSlack, startFakeSlack } from "./fakes/slack.ts";

const SECRETS = { botToken: BOT_TOKEN, appToken: APP_TOKEN };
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

async function withSlack(fn: (slack: FakeSlack) => Promise<void>): Promise<void> {
  const slack = await startFakeSlack();
  try {
    await fn(slack);
  } finally {
    await slack.close();
  }
}

async function withDiscord(fn: (fake: FakeDiscord) => Promise<void>): Promise<void> {
  const fake = new FakeDiscord();
  await fake.start();
  try {
    await fn(fake);
  } finally {
    await fake.close();
  }
}

/** A Discord adapter's chatInfo, which the factory's adapter always has. */
function discordInfo(fake: FakeDiscord, token = DISCORD_TOKEN) {
  const adapter = discordFactory({ api: fake.api, random: () => 0 }).create(BRIDGE, { botToken: token });
  const info = adapter.chatInfo?.bind(adapter);
  assert.ok(info, "the Discord adapter names chats");
  return info;
}

/** The error a promise rejects with. */
async function failure(p: Promise<unknown>): Promise<unknown> {
  return p.then(
    () => assert.fail("expected the lookup to fail"),
    (err: unknown) => err,
  );
}

const plainError = (err: unknown): boolean => err instanceof BridgeError && !(err instanceof BridgeAuthError);

test("Slack chatInfo names channels, private channels, DMs by display name and group DMs", async () => {
  await withSlack(async (slack) => {
    const adapter = new SlackAdapter(SECRETS, { apiBase: slack.apiBase });
    const signal = new AbortController().signal;
    assert.deepEqual(await adapter.chatInfo("C1", signal), { name: "#general" });
    assert.deepEqual(await adapter.chatInfo("G1", signal), { name: "#secret-plans" });
    assert.deepEqual(await adapter.chatInfo("D1", signal), { name: "Ana" });
    assert.deepEqual(await adapter.chatInfo("D2", signal), { name: "Bo Chen" });
    assert.deepEqual(await adapter.chatInfo("M1", signal), { name: "ana, bo" });
    assert.deepEqual(
      slack.calls.map((c) => [c.method, c.params.channel ?? c.params.user, c.token]),
      [
        ["conversations.info", "C1", BOT_TOKEN],
        ["conversations.info", "G1", BOT_TOKEN],
        ["conversations.info", "D1", BOT_TOKEN],
        ["users.info", "U1", BOT_TOKEN],
        ["conversations.info", "D2", BOT_TOKEN],
        ["users.info", "U2", BOT_TOKEN],
        ["conversations.info", "M1", BOT_TOKEN],
      ],
    );
  });
});

test("Slack chatInfo: a missing scope or refused token is a plain error, never one that stops the bridge", async () => {
  await withSlack(async (slack) => {
    const adapter = new SlackAdapter(SECRETS, { apiBase: slack.apiBase });
    const signal = new AbortController().signal;
    slack.failWith("conversations.info", "missing_scope");
    const err = await failure(adapter.chatInfo("C1", signal));
    assert.ok(plainError(err));
    assert.match(String(err), /missing_scope/);
    assert.doesNotMatch(String(err), new RegExp(BOT_TOKEN));
    slack.failWith("users.info", "missing_scope");
    assert.ok(plainError(await failure(adapter.chatInfo("D1", signal))));
    slack.failWith("conversations.info", "invalid_auth");
    assert.ok(plainError(await failure(adapter.chatInfo("C1", signal))));
    assert.match(String(await failure(adapter.chatInfo("C404", signal))), /channel_not_found/);
    slack.rateLimit("conversations.info", 2);
    assert.ok((await failure(adapter.chatInfo("C1", signal))) instanceof RetryAfterError);
    // Once the scope is there, the name comes back.
    assert.deepEqual(await adapter.chatInfo("C1", signal), { name: "#general" });
  });
});

test("Slack group DM names list the people", () => {
  assert.equal(groupDmName("mpdm-ana--bo--cy-1"), "ana, bo, cy");
  assert.equal(groupDmName("odd"), "odd");
});

test("Discord chatInfo names server channels with their server, DMs by person, group DMs by people", async () => {
  await withDiscord(async (fake) => {
    const info = discordInfo(fake);
    const signal = new AbortController().signal;
    assert.deepEqual(await info("100", signal), { name: "#general (Acme)" });
    assert.deepEqual(await info("101", signal), { name: "#random (Acme)" });
    assert.deepEqual(await info("200", signal), { name: "Ana" });
    assert.deepEqual(await info("300", signal), { name: "ana, bo" });
    // A server the bot can't see leaves the server's name out.
    assert.deepEqual(await info("102", signal), { name: "#hidden" });
    // Each server is asked once.
    assert.deepEqual(
      fake.calls.map((c) => `${c.method} ${c.path}`),
      [
        "GET /channels/100",
        "GET /guilds/g1",
        "GET /channels/101",
        "GET /channels/200",
        "GET /channels/300",
        "GET /channels/102",
        "GET /guilds/g2",
      ],
    );
  });
});

test("Discord chatInfo: no access or no channel is a plain error; a refused token never stops the bridge", async () => {
  await withDiscord(async (fake) => {
    const signal = new AbortController().signal;
    const info = discordInfo(fake);
    assert.ok(plainError(await failure(info("forbidden", signal))));
    assert.ok(plainError(await failure(info("missing", signal))));
    const err = await failure(discordInfo(fake, "wrong-token")("100", signal));
    assert.ok(plainError(err));
    assert.doesNotMatch(String(err), /wrong-token/);
    fake.rateLimits.push(1);
    assert.ok((await failure(info("100", signal))) instanceof RetryAfterError);
  });
});
