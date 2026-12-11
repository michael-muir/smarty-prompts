// Microsoft Teams bridge (#325): the inbound route and its Bot Framework JWT checks, the public URL requirement,
// replies, updates and Adaptive Card buttons through the connector, against a fake Bot Framework. Offline.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BotRegistry } from "../src/bots.ts";
import { BridgeAuthError, BridgeError, RetryAfterError } from "../src/bridges/adapter.ts";
import { BridgeManager, type BridgeSink, type Delivery } from "../src/bridges/manager.ts";
import { BridgeStore } from "../src/bridges/store.ts";
import { NEEDS_PUBLIC_URL, teamsEndpoint, teamsFactory, toActivity, toInbound } from "../src/bridges/teams.ts";
import { LocalFolderComputers } from "../src/computer.ts";
import { Gateway } from "../src/gateway.ts";
import { createHttpServer } from "../src/http.ts";
import { Credentials, MemoryKeyStore } from "../src/keys.ts";
import { FakeProvider } from "../src/providers/fake.ts";
import type { ProviderRegistry } from "../src/providers/index.ts";
import { MemorySecretStore } from "../src/secrets.ts";
import { TranscriptStore } from "../src/transcript.ts";
import type { Bridge, BridgeEvent, ProviderId } from "../src/types.ts";
import { FakeBotFramework, TEAMS_APP_ID, TEAMS_SECRETS } from "./fakes/teams.ts";

const PUBLIC = "https://bots.example.test";

const BRIDGE: Bridge = {
  id: "t1",
  ownerId: null,
  visibility: "private",
  kind: "teams",
  name: "Teams",
  secretRefs: ["appId", "appPassword", "tenantId"],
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

async function withFake(run: (fake: FakeBotFramework) => Promise<void>): Promise<void> {
  const fake = new FakeBotFramework();
  await fake.start();
  try {
    await run(fake);
  } finally {
    await fake.close();
  }
}

function factory(fake: FakeBotFramework, publicUrl: string | undefined = PUBLIC) {
  return teamsFactory({ publicUrl, openIdUrl: fake.openIdUrl, tokenUrl: fake.tokenUrl });
}

/** A running adapter, with the events it hands the core and `hub.receive` posting an activity to its webhook. */
async function running(fake: FakeBotFramework) {
  const a = factory(fake).create(BRIDGE, TEAMS_SECRETS);
  const ctl = new AbortController();
  const events: BridgeEvent[] = [];
  const done = a.connect(ctl.signal, (e) => events.push(e));
  await waitFor(() => events.some((e) => e.kind === "ready"), "ready");
  const hub = {
    receive: (_id: string, authorization: string | undefined, activity: unknown) => {
      assert.ok(a.webhook);
      return a.webhook({
        method: "POST",
        headers: authorization ? { authorization } : {},
        query: {},
        body: Buffer.from(JSON.stringify(activity)),
      });
    },
  };
  return { a, hub, ctl, events, done };
}

test("check needs an https public URL and the app's credentials", async () => {
  await withFake(async (fake) => {
    const signal = AbortSignal.timeout(2000);
    for (const url of ["", "http://bots.example.test", "not a url"]) {
      await assert.rejects(
        factory(fake, url).check(TEAMS_SECRETS, signal),
        (err: unknown) => err instanceof BridgeError && err.message === NEEDS_PUBLIC_URL,
      );
    }
    assert.deepEqual(await factory(fake).check(TEAMS_SECRETS, signal), { account: `Azure Bot ${TEAMS_APP_ID}` });
    await assert.rejects(factory(fake).check({ ...TEAMS_SECRETS, appPassword: "wrong" }, signal), BridgeAuthError);
    assert.deepEqual(factory(fake).secretNames, ["appId", "appPassword", "tenantId"]);
    assert.equal(teamsEndpoint(`${PUBLIC}/`, "t1"), `${PUBLIC}/bridges/t1/teams/messages`);
  });
});

test("without an https public URL the bridge doesn't start and says why", async () => {
  await withFake(async (fake) => {
    const a = factory(fake, "http://bots.example.test").create(BRIDGE, TEAMS_SECRETS);
    await assert.rejects(
      a.connect(AbortSignal.timeout(2000), () => {}),
      (err: unknown) => err instanceof BridgeAuthError && /GATEWAY_PUBLIC_URL/.test(err.message),
    );
    const refused = factory(fake).create(BRIDGE, { ...TEAMS_SECRETS, tenantId: "other" });
    await assert.rejects(
      refused.connect(AbortSignal.timeout(2000), () => {}),
      BridgeAuthError,
    );
  });
});

test("a signed activity reaches the core; bad tokens are refused with 401 before anything is read", async () => {
  await withFake(async (fake) => {
    const { hub, ctl, events, done } = await running(fake);
    const act = fake.activity({ text: "<at>Nova</at> hi&nbsp;there" });
    const ok = await hub.receive("t1", `Bearer ${fake.jwt()}`, act);
    assert.equal(ok.status, 200);
    const message = events.find((e) => e.kind === "message");
    assert.deepEqual(message, {
      kind: "message",
      id: "act-1",
      chatId: "a:chat1",
      userId: "aad-ada",
      userName: "Ada",
      text: "@Nova hi there",
      at: Date.parse("2026-12-08T10:00:00.000Z"),
    });

    const refused: [string, string | undefined, Record<string, unknown>?][] = [
      ["no token", undefined],
      ["not a JWT", "Bearer abc"],
      ["wrong audience", `Bearer ${fake.jwt({ aud: "someone-else" })}`],
      ["wrong issuer", `Bearer ${fake.jwt({ iss: "https://evil.example" })}`],
      ["expired", `Bearer ${fake.jwt({ exp: Math.floor(Date.now() / 1000) - 3600 })}`],
      ["not valid yet", `Bearer ${fake.jwt({ nbf: Math.floor(Date.now() / 1000) + 3600 })}`],
      ["another key", `Bearer ${fake.jwt({}, { key: fake.otherKey })}`],
      ["unknown kid", `Bearer ${fake.jwt({}, { kid: "nope" })}`],
      ["alg none", `Bearer ${fake.jwt({}, { alg: "none" })}`],
      ["other service URL", `Bearer ${fake.jwt({ serviceurl: "https://evil.example/" })}`],
      ["not endorsed for the channel", `Bearer ${fake.jwt()}`, { channelId: "slack" }],
    ];
    for (const [why, auth, over] of refused) {
      const r = await hub.receive("t1", auth, fake.activity({ id: `bad-${why}`, ...over }));
      assert.equal(r.status, 401, why);
    }
    assert.equal(events.filter((e) => e.kind === "message").length, 1);
    // Keys are cached: an unknown kid doesn't refetch more than once a minute.
    assert.equal(fake.keyFetches, 1);
    ctl.abort();
    await done;
    assert.equal((await hub.receive("t1", `Bearer ${fake.jwt()}`, act)).status, 503, "unregistered on abort");
  });
});

test("replies, updates and Adaptive Card buttons go through the connector; a card press comes back", async () => {
  await withFake(async (fake) => {
    const { a, hub, ctl, events, done } = await running(fake);
    const signal = AbortSignal.timeout(3000);
    await assert.rejects(a.send("a:chat1", { text: "too early" }, signal), /message in that Teams chat first/);
    await hub.receive("t1", `Bearer ${fake.jwt()}`, fake.activity());

    const ref = await a.send(
      "a:chat1",
      {
        text: "Run **this**?",
        buttons: [
          { label: "Approve", payload: "ap1", style: "primary" },
          { label: "Deny", payload: "dn1", style: "danger" },
        ],
      },
      signal,
    );
    assert.deepEqual(ref, { chatId: "a:chat1", id: "reply-1" });
    const post = fake.calls[0];
    assert.equal(post?.method, "POST");
    assert.equal(post?.path, "/v3/conversations/a:chat1/activities");
    assert.equal(post?.json.textFormat, "markdown");
    assert.equal(post?.json.text, "Run **this**?");
    const card = (
      post?.json.attachments as unknown as { contentType: string; content: { actions: unknown[] } }[] | undefined
    )?.[0];
    assert.equal(card?.contentType, "application/vnd.microsoft.card.adaptive");
    assert.deepEqual(card?.content.actions, [
      { type: "Action.Submit", title: "Approve", data: { bridgePayload: "ap1" }, style: "positive" },
      { type: "Action.Submit", title: "Deny", data: { bridgePayload: "dn1" }, style: "destructive" },
    ]);

    await a.edit(ref, { text: "Approved" }, signal);
    const put = fake.calls[1];
    assert.equal(put?.method, "PUT");
    assert.equal(put?.path, "/v3/conversations/a:chat1/activities/reply-1");
    assert.deepEqual(put?.json.attachments, [], "buttons removed");
    assert.equal(fake.tokenRequests, 1, "the connector token is reused");

    await hub.receive(
      "t1",
      `Bearer ${fake.jwt()}`,
      fake.activity({ id: "act-2", text: undefined, value: { bridgePayload: "ap1" }, replyToId: "reply-1" }),
    );
    const press = events.find((e) => e.kind === "button");
    assert.deepEqual(press && press.kind === "button" && [press.userId, press.payload, press.message], [
      "aad-ada",
      "ap1",
      { chatId: "a:chat1", id: "reply-1" },
    ]);
    ctl.abort();
    await done;
  });
});

test("download fetches inbound files, with the bot's token only on the connector's own addresses", async () => {
  await withFake(async (fake) => {
    const { a, hub, ctl, done } = await running(fake);
    await hub.receive("t1", `Bearer ${fake.jwt()}`, fake.activity());
    assert.ok(a.download);
    const signal = AbortSignal.timeout(2000);
    const inline = await a.download({ id: `${fake.serviceUrl}attachments/i1`, name: "i.png", size: 0 }, signal);
    assert.equal(Buffer.from(inline).toString(), "contents of /connector/attachments/i1");
    const signed = await a.download({ id: `${fake.base}/files/plan.pdf`, name: "plan.pdf", size: 0 }, signal);
    assert.equal(Buffer.from(signed).toString(), "contents of /files/plan.pdf");
    ctl.abort();
    await done;
  });
});

test("markup: Teams HTML comes in as Markdown with @mentions", () => {
  const m = toInbound({
    type: "message",
    id: "m1",
    conversation: { id: "a:c" },
    from: { id: "u" },
    text: "<p><at>Smarty</at>&nbsp;a &amp; b</p>",
  });
  assert.equal(m?.kind === "message" ? m.text : "", "@Smarty a & b");
});

test("channel threads, edits, deletes and files map both ways; a 429 is RetryAfterError", async () => {
  await withFake(async (fake) => {
    const { a, hub, ctl, events, done } = await running(fake);
    const thread = { id: "19:chan@thread.tacv2;messageid=root1", name: "General" };
    await hub.receive(
      "t1",
      `Bearer ${fake.jwt()}`,
      fake.activity({
        conversation: thread,
        attachments: [
          { contentType: "text/html", content: "<p>x</p>" },
          {
            contentType: "application/vnd.microsoft.teams.file.download.info",
            name: "plan.pdf",
            content: { downloadUrl: "https://files.example/plan.pdf" },
          },
        ],
      }),
    );
    const msg = events.find((e) => e.kind === "message");
    assert.ok(msg && msg.kind === "message");
    assert.equal(msg.chatId, "19:chan@thread.tacv2");
    assert.equal(msg.replyThread, "root1");
    assert.equal(msg.chatName, "General");
    assert.deepEqual(msg.files, [{ id: "https://files.example/plan.pdf", name: "plan.pdf", size: 0 }]);

    const ref = await a.send(msg.chatId, { text: "in thread", replyThread: "root1" }, AbortSignal.timeout(2000));
    assert.equal(fake.calls[0]?.path, "/v3/conversations/19:chan@thread.tacv2;messageid=root1/activities");
    await a.edit(ref, { text: "edited" }, AbortSignal.timeout(2000));
    assert.equal(fake.calls[1]?.path, "/v3/conversations/19:chan@thread.tacv2;messageid=root1/activities/reply-1");

    fake.rateLimits.push(3);
    await assert.rejects(
      a.send(msg.chatId, { text: "x" }, AbortSignal.timeout(2000)),
      (err: unknown) => err instanceof RetryAfterError && err.retryAfterMs === 3000,
    );

    const edit = toInbound(fake.activity({ type: "messageUpdate", text: "changed" }));
    assert.equal(edit?.kind, "edit");
    assert.equal(edit?.kind === "edit" && edit.id, "act-1@2026-12-08T10:00:00.000Z");
    assert.equal(toInbound(fake.activity({ type: "messageDelete" }))?.kind, "delete");
    assert.equal(toInbound(fake.activity({ type: "conversationUpdate" })), undefined);
    const withFile = toActivity({ text: "Done", files: [{ name: "out.csv", path: "/w/out.csv" }] });
    assert.match(String(withFile.text), /Files can't be sent to Teams yet: out\.csv/);
    ctl.abort();
    await done;
  });
});

test("POST /bridges/:id/teams/messages (and /teams/webhook) needs no gateway token, only the Bot Framework JWT", async () => {
  const dir = mkdtempSync(join(tmpdir(), "teams-http-"));
  const fake = new FakeBotFramework();
  await fake.start();
  let server: Server | undefined;
  const store = new BridgeStore(dir, new MemorySecretStore());
  const delivered: Delivery[] = [];
  const sink: BridgeSink = {
    visibleBots: () => [{ id: "nova", name: "Nova" }],
    message: async (d) => {
      delivered.push(d);
    },
  };
  const manager = new BridgeManager({ store, factories: [factory(fake)], sink });
  try {
    const bridge = store.create(
      { kind: "teams", name: "Teams", secrets: TEAMS_SECRETS, allow: ["aad-ada"] },
      null,
      "Azure Bot",
    );
    store.link(bridge.id, { chatId: "a:chat1", botId: "nova" });
    manager.start(bridge.id);
    await waitFor(() => manager.status(bridge.id).state === "connected", "connected");

    const bots = new BotRegistry(dir, [
      { id: "nova", name: "Nova", provider: "fake", avatar: { shape: "star", color: "violet" } },
    ]);
    const transcripts = new TranscriptStore(dir);
    const providers: ProviderRegistry = new Map<ProviderId, FakeProvider>([["fake", new FakeProvider(0)]]);
    const gateway = new Gateway(bots, transcripts, providers, new LocalFolderComputers(dir));
    const credentials = new Credentials(new MemoryKeyStore(), {});
    server = createHttpServer({
      gateway,
      bots,
      store: transcripts,
      providers,
      credentials,
      token: "launch-token",
      bridges: { manager, store },
    });
    await new Promise<void>((r) => server?.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/bridges`;
    const url = `${base}/${bridge.id}/teams/messages`;
    const post = (auth: string, to = url, id = "act-1") =>
      fetch(to, {
        method: "POST",
        headers: { authorization: auth, "content-type": "application/json" },
        body: JSON.stringify(fake.activity({ id })),
      });
    assert.equal((await post("Bearer launch-token")).status, 401, "the gateway token isn't a Bot Framework token");
    assert.equal((await post(`Bearer ${fake.jwt()}`)).status, 200);
    await waitFor(() => delivered.length === 1, "delivery");
    assert.equal(delivered[0]?.target.botId, "nova");
    assert.equal(delivered[0]?.event.text, "hello");
    // The shared webhook route (#351) reaches the same adapter.
    assert.equal((await post(`Bearer ${fake.jwt()}`, `${base}/${bridge.id}/teams/webhook`, "act-2")).status, 200);
    await waitFor(() => delivered.length === 2, "delivery through the shared route");
    assert.equal((await post(`Bearer ${fake.jwt()}`, `${base}/nope/teams/webhook`)).status, 404, "no such bridge");
    assert.equal((await post(`Bearer ${fake.jwt()}`, `${base}/${bridge.id}/slack/webhook`)).status, 404, "wrong app");
    // Other bridge routes still need the gateway token.
    const list = await fetch(url.replace(/\/[^/]+\/teams\/messages$/, ""));
    assert.equal(list.status, 401);
  } finally {
    await manager.stopAll();
    if (server) {
      server.closeAllConnections();
      await new Promise<void>((r) => server?.close(() => r()));
    }
    await fake.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
