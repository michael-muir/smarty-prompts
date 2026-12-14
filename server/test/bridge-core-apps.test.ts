// Bridge core for more apps (#351): new kinds, button limits, held replies for closed windows, cached chat names,
// the shared webhook route, plain settings and adapter state, against the fake app. Offline, with an injected clock.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BotRegistry } from "../src/bots.ts";
import type { AdapterFactory } from "../src/bridges/adapter.ts";
import { cardMessage } from "../src/bridges/approvals.ts";
import {
  BridgeManager,
  type BridgeSink,
  CHAT_INFO_RETRY_MS,
  CHAT_INFO_TTL_MS,
  type Delivery,
  fitButtons,
  HELD_PREFIX,
} from "../src/bridges/manager.ts";
import { bridgeRoute, readNewBridge } from "../src/bridges/routes.ts";
import { BridgeStore, BridgeStoreError } from "../src/bridges/store.ts";
import { LocalFolderComputers } from "../src/computer.ts";
import { Gateway } from "../src/gateway.ts";
import { createHttpServer } from "../src/http.ts";
import { Credentials, MemoryKeyStore } from "../src/keys.ts";
import { FakeProvider } from "../src/providers/fake.ts";
import type { ProviderRegistry } from "../src/providers/index.ts";
import { MemorySecretStore } from "../src/secrets.ts";
import { TranscriptStore } from "../src/transcript.ts";
import {
  BRIDGE_KINDS,
  type BridgeApp,
  type BridgeEvent,
  type BridgeField,
  type BridgeKind,
  type ChatInfo,
  type ProviderId,
  type PublicBridge,
} from "../src/types.ts";
import { FAKE_LIMITS, FAKE_TOKEN, FakeApp } from "./fakes/bridge.ts";

async function waitFor(check: () => boolean, what: string, ms = 2000): Promise<void> {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 2));
  }
}

const settle = () => new Promise((r) => setTimeout(r, 10));

interface SetupOptions {
  kind?: BridgeKind;
  fields?: BridgeField[];
  webhook?: boolean;
  secretNames?: string[];
  publicUrl?: string;
}

function setup(over: SetupOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), "bridge-apps-"));
  const store = new BridgeStore(dir, new MemorySecretStore());
  const app = new FakeApp();
  const delivered: Delivery[] = [];
  const clock = { t: 1_000_000 };
  const sink: BridgeSink = {
    visibleBots: () => [{ id: "nova", name: "Nova" }],
    message: async (d) => {
      delivered.push(d);
    },
  };
  const kind = over.kind ?? "whatsapp";
  const manager = new BridgeManager({
    store,
    factories: [
      app.factory(kind, {
        ...(over.fields ? { fields: over.fields } : {}),
        ...(over.webhook ? { webhook: true } : {}),
        ...(over.secretNames ? { secretNames: over.secretNames } : {}),
      }),
    ],
    sink,
    backoff: { minMs: 5, maxMs: 40, random: () => 0 },
    now: () => clock.t,
    ...(over.publicUrl ? { publicUrl: over.publicUrl } : {}),
  });
  const cleanup = async () => {
    await manager.stopAll();
    rmSync(dir, { recursive: true, force: true });
  };
  /** Adds a bridge allowing u1, chat-1 linked to Nova, connected. */
  const add = async (config?: Record<string, string>) => {
    const opened = app.nextConnection();
    const bridge = await manager.add(
      { kind, name: "Phone", secrets: { botToken: FAKE_TOKEN }, ...(config ? { config } : {}), allow: ["u1"] },
      null,
      new AbortController().signal,
    );
    store.link(bridge.id, { chatId: "chat-1", botId: "nova" });
    const conn = await opened;
    conn.emit({ kind: "ready" });
    await waitFor(() => manager.status(bridge.id).state === "connected", "connected");
    return { bridge, conn };
  };
  return { dir, store, app, manager, delivered, clock, add, cleanup };
}

const msg = (id: string, chatId = "chat-1", text = "hello"): BridgeEvent => ({
  kind: "message",
  id,
  chatId,
  userId: "u1",
  text,
  at: 0,
});

// --- kinds ---

test("whatsapp, matrix and signal are bridge kinds; stores saved before #351 load unchanged", async () => {
  assert.deepEqual(BRIDGE_KINDS, ["slack", "telegram", "discord", "teams", "whatsapp", "matrix", "signal", "email"]);
  for (const kind of ["whatsapp", "matrix", "signal"]) {
    const read = readNewBridge({ kind, name: "x", secrets: {}, config: { homeserver: "https://m.example" } });
    assert.equal(typeof read, "object", kind);
    assert.equal(typeof read === "object" && read.config?.homeserver, "https://m.example");
  }
  assert.equal(
    readNewBridge({ kind: "signal", name: "x", secrets: {}, config: { n: 1 } }),
    "config must be an object of strings.",
  );

  const dir = mkdtempSync(join(tmpdir(), "bridge-old-"));
  try {
    const old = {
      id: "b1",
      ownerId: null,
      visibility: "private",
      kind: "slack",
      name: "Old",
      secretRefs: ["botToken"],
      allow: ["U1"],
      links: [{ chatId: "C1", botId: "nova", linkedAt: 5 }],
      account: "@old",
      createdAt: 1,
    };
    writeFileSync(join(dir, "bridges.json"), JSON.stringify({ bridges: [old] }));
    const store = new BridgeStore(dir, new MemorySecretStore());
    assert.deepEqual(store.list(), [old]);
    assert.equal(store.stateOf("b1"), undefined, "no state saved yet");
    const made = store.create({ kind: "matrix", name: "Room", secrets: { accessToken: "tok-12345" } }, null);
    assert.equal(made.kind, "matrix");
    assert.equal(made.config, undefined, "no settings: no config key");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- buttons ---

test("buttons that don't fit the app's limits are left off; cards keep their approve N / deny N line", () => {
  const card = cardMessage(
    { kind: "approval", tool: "shell", summary: "Run ls", state: "pending" } as Parameters<typeof cardMessage>[0],
    3,
    { approve: "ap_a", deny: "ap_d" },
  );
  assert.equal(card.buttons?.length, 2);
  assert.equal(fitButtons(card, undefined), card, "no limits known");
  assert.equal(fitButtons(card, FAKE_LIMITS), card, "no button limits: unchanged");
  assert.equal(fitButtons(card, { ...FAKE_LIMITS, buttons: 3, buttonTitle: 20 }), card, "WhatsApp's 3 × 20 fit");
  for (const limits of [
    { ...FAKE_LIMITS, buttons: 0 },
    { ...FAKE_LIMITS, buttons: 1 },
    { ...FAKE_LIMITS, buttons: 3, buttonTitle: 5 },
  ]) {
    const fitted = fitButtons(card, limits);
    assert.equal(fitted.buttons, undefined);
    assert.match(fitted.text, /Reply `approve 3` or `deny 3`\./);
  }
});

test("a card sent through a bridge whose app has no buttons goes out as text", async () => {
  const s = setup({ kind: "signal" });
  try {
    s.app.limits = { ...FAKE_LIMITS, buttons: 0 };
    const { bridge } = await s.add();
    await s.manager.send(bridge.id, "chat-1", {
      text: "**Approval 1:** Run ls (shell)\n\nReply `approve 1` or `deny 1`.",
      buttons: [{ label: "Approve", payload: "ap_x" }],
    });
    await s.manager.edit(
      bridge.id,
      { chatId: "chat-1", id: "m1" },
      { text: "x", buttons: [{ label: "A", payload: "p" }] },
    );
    assert.equal(s.app.sent[0]?.message.buttons, undefined);
    assert.match(s.app.sent[0]?.message.text ?? "", /approve 1/);
    assert.equal(s.app.edits[0]?.message.buttons, undefined);
  } finally {
    await s.cleanup();
  }
});

// --- closed windows ---

test("a closed window holds replies, tells the chat once, and delivers them in order when the person writes", async () => {
  const s = setup();
  try {
    const { bridge, conn } = await s.add();
    s.app.closed.add("chat-1");
    const first = await s.manager.send(bridge.id, "chat-1", { text: "Working on it" });
    const second = await s.manager.send(bridge.id, "chat-1", { text: "Done: 42" });
    assert.ok(first.id.startsWith(HELD_PREFIX) && second.id.startsWith(HELD_PREFIX));
    assert.notEqual(first.id, second.id);
    await waitFor(() => s.app.notices.length === 1, "the notice");
    await settle();
    assert.deepEqual(s.app.notices, ["chat-1"], "told once per closed window");
    assert.equal(s.app.sent.length, 0, "nothing free-form went out");
    assert.equal(s.manager.holding(bridge.id, "chat-1"), 2);
    // An edit of a held message changes what will go out.
    await s.manager.edit(bridge.id, first, { text: "Working on it (edited)" });
    // Another chat is unaffected.
    await s.manager.send(bridge.id, "chat-2", { text: "elsewhere" });
    assert.equal(s.app.sent[0]?.chatId, "chat-2");

    // The person writes: the window opens (the adapter notes it), and what waited goes first.
    s.app.closed.delete("chat-1");
    conn.emit(msg("in-1"));
    await waitFor(() => s.delivered.length === 1, "the delivery");
    assert.deepEqual(
      s.app.sent.slice(1).map((m) => m.message.text),
      ["Working on it (edited)", "Done: 42"],
    );
    assert.equal(s.manager.holding(bridge.id, "chat-1"), 0);
    // A held ref, once delivered, edits the posted message.
    await s.manager.edit(bridge.id, second, { text: "Done: 43" });
    assert.deepEqual(s.app.edits.at(-1), { ref: { chatId: "chat-1", id: "m3" }, message: { text: "Done: 43" } });

    // Closed again: told again.
    s.app.closed.add("chat-1");
    await s.manager.send(bridge.id, "chat-1", { text: "later" });
    await waitFor(() => s.app.notices.length === 2, "a second notice");
  } finally {
    await s.cleanup();
  }
});

test("a notice the adapter can't send shows on the bridge's status until the chat writes again", async () => {
  const s = setup();
  try {
    const { bridge, conn } = await s.add();
    s.app.closed.add("chat-1");
    s.app.noticeError = "Set a message template to tell people a reply is waiting.";
    await s.manager.send(bridge.id, "chat-1", { text: "reply" });
    await waitFor(() => s.manager.status(bridge.id).notice !== undefined, "the notice on the status");
    assert.equal(s.manager.status(bridge.id).notice, s.app.noticeError);
    assert.equal(s.manager.status(bridge.id).state, "connected");
    s.app.closed.delete("chat-1");
    conn.emit(msg("in-1"));
    await waitFor(() => s.delivered.length === 1, "the delivery");
    assert.equal(s.manager.status(bridge.id).notice, undefined);
    assert.equal(s.app.sent[0]?.message.text, "reply");
  } finally {
    await s.cleanup();
  }
});

test("still closed after a message (an adapter that didn't reopen): replies keep waiting, none lost", async () => {
  const s = setup();
  try {
    const { bridge, conn } = await s.add();
    s.app.closed.add("chat-1");
    await s.manager.send(bridge.id, "chat-1", { text: "a" });
    conn.emit(msg("in-1"));
    await waitFor(() => s.delivered.length === 1, "the delivery");
    assert.equal(s.manager.holding(bridge.id, "chat-1"), 1);
    s.app.closed.delete("chat-1");
    conn.emit(msg("in-2"));
    await waitFor(() => s.delivered.length === 2, "the second delivery");
    assert.deepEqual(
      s.app.sent.map((m) => m.message.text),
      ["a"],
    );
  } finally {
    await s.cleanup();
  }
});

// --- chat names ---

test("chat names come from chatInfo, cached 24 h per bridge; failures are retried at most hourly", async () => {
  const s = setup({ kind: "matrix" });
  try {
    s.app.chatInfos = new Map<string, ChatInfo | Error>([
      ["chat-1", { name: "Planning" }],
      ["room-9", { name: "Secret\u0007 room", encrypted: true }],
      ["room-x", new Error("missing scope")],
    ]);
    const { bridge, conn } = await s.add();
    const view = () => s.manager.view(s.store.get(bridge.id) ?? bridge);
    // Unlinked chats are looked up as people write in them; linked ones when the bridge is viewed.
    conn.emit(msg("a", "room-9"));
    conn.emit(msg("b", "room-x"));
    await waitFor(() => s.app.infoCalls.length === 2, "lookups of the new chats");
    view();
    await waitFor(() => s.app.infoCalls.includes("chat-1"), "the linked chat's lookup");
    await settle();
    const v: PublicBridge = view();
    assert.equal(v.links[0]?.chatName, "Planning");
    const recent = v.recentChats ?? [];
    assert.deepEqual(
      recent.map((c) => [c.chatId, c.chatName, c.encrypted]),
      [
        ["room-9", "Secret  room", true],
        ["room-x", undefined, undefined],
      ],
      "names made safe to show; a failed lookup leaves the ID",
    );
    assert.equal(s.store.get(bridge.id)?.links[0]?.chatName, undefined, "names aren't written into the store");

    const calls = s.app.infoCalls.length;
    view();
    conn.emit(msg("c", "room-9"));
    await settle();
    assert.equal(s.app.infoCalls.length, calls, "fresh answers and recent failures aren't asked again");

    s.clock.t += CHAT_INFO_RETRY_MS;
    view();
    await waitFor(() => s.app.infoCalls.filter((c) => c === "room-x").length === 2, "the failure retried");
    assert.equal(s.app.infoCalls.filter((c) => c === "chat-1").length, 1, "the good answer is still fresh");

    s.app.chatInfos.set("chat-1", { name: "Planning v2" });
    s.clock.t += CHAT_INFO_TTL_MS;
    view();
    await waitFor(() => s.manager.chatName(bridge.id, "chat-1") === "Planning v2", "the name refreshed");
  } finally {
    await s.cleanup();
  }
});

test("adapters without chatInfo keep the names their events carry", async () => {
  const s = setup({ kind: "signal" });
  try {
    const { bridge, conn } = await s.add();
    conn.emit({ ...msg("a", "group.x"), chatName: "Family" } as BridgeEvent);
    await waitFor(
      () => (s.manager.recentChats(s.store.get(bridge.id) ?? bridge)[0]?.chatName ?? "") === "Family",
      "name",
    );
    assert.equal(s.app.infoCalls.length, 0);
  } finally {
    await s.cleanup();
  }
});

// --- webhooks ---

test("webhooks reach the running adapter of that bridge and kind only, raw", async () => {
  const s = setup({ webhook: true, publicUrl: "https://bots.example.test/" });
  try {
    const req = {
      method: "POST" as const,
      headers: { "x-hub-signature-256": "sha256=ab" },
      query: {},
      body: new Uint8Array([1, 2]),
    };
    assert.equal((await s.manager.webhook("nope", "whatsapp", req)).status, 404);
    const { bridge, conn } = await s.add();
    assert.equal((await s.manager.webhook(bridge.id, "matrix", req)).status, 404, "another app's path");
    const ok = await s.manager.webhook(bridge.id, "whatsapp", req);
    assert.deepEqual(ok, { status: 200, body: { ok: true } });
    assert.deepEqual(s.app.webhooks[0], req);
    assert.equal(s.manager.view(bridge).webhookUrl, `https://bots.example.test/bridges/${bridge.id}/whatsapp/webhook`);
    conn.end(new Error("dropped"));
    await waitFor(() => s.manager.status(bridge.id).state === "retrying", "retrying");
    assert.equal((await s.manager.webhook(bridge.id, "whatsapp", req)).status, 503, "apps retry a 503");
  } finally {
    await s.cleanup();
  }
});

test("GET and POST /bridges/:id/:kind/webhook need no gateway token and pass the raw body, headers and query", async () => {
  const s = setup({ webhook: true });
  let server: Server | undefined;
  try {
    const { bridge } = await s.add();
    const bots = new BotRegistry(s.dir, [
      { id: "nova", name: "Nova", provider: "fake", avatar: { shape: "star", color: "violet" } },
    ]);
    const transcripts = new TranscriptStore(s.dir);
    const providers: ProviderRegistry = new Map<ProviderId, FakeProvider>([["fake", new FakeProvider(0)]]);
    server = createHttpServer({
      gateway: new Gateway(bots, transcripts, providers, new LocalFolderComputers(s.dir)),
      bots,
      store: transcripts,
      providers,
      credentials: new Credentials(new MemoryKeyStore(), {}),
      token: "launch-token",
      bridges: { manager: s.manager, store: s.store },
    });
    await new Promise<void>((r) => server?.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const url = `${base}/bridges/${bridge.id}/whatsapp/webhook`;
    const got = await fetch(`${url}?hub.mode=subscribe&challenge=c-123`);
    assert.equal(got.status, 200);
    assert.equal(await got.text(), "c-123");
    assert.match(got.headers.get("content-type") ?? "", /^text\/plain/);
    const raw = '{"entry": [ 1 ,2]}';
    const posted = await fetch(`${base}/api/v1/bridges/${bridge.id}/whatsapp/webhook`, {
      method: "POST",
      headers: { "x-hub-signature-256": "sha256=00", "content-type": "application/json" },
      body: raw,
    });
    assert.equal(posted.status, 200);
    const req = s.app.webhooks[1];
    assert.equal(Buffer.from(req?.body ?? []).toString(), raw, "byte for byte");
    assert.equal(req?.headers["x-hub-signature-256"], "sha256=00");
    assert.equal(s.app.webhooks[0]?.query["hub.mode"], "subscribe");
    assert.equal((await fetch(url, { method: "PUT" })).status, 401, "other methods are ordinary routes");
    // The apps list needs the gateway token like every other bridge route.
    assert.equal((await fetch(`${base}/bridges/apps`)).status, 401);
    const apps = await fetch(`${base}/bridges/apps`, { headers: { authorization: "Bearer launch-token" } });
    assert.equal(apps.status, 200);
    assert.deepEqual(
      ((await apps.json()) as BridgeApp[]).map((a) => [a.kind, a.webhook]),
      [["whatsapp", true]],
    );
  } finally {
    if (server) {
      server.closeAllConnections();
      await new Promise<void>((r) => server?.close(() => r()));
    }
    await s.cleanup();
  }
});

// --- settings, fields and state ---

test("declared fields: plain settings are saved as config with defaults; a required one is asked for", async () => {
  const fields: BridgeField[] = [
    { name: "botToken", label: "Access token", secret: true, required: true },
    { name: "appSecret", label: "App secret", secret: true, required: false },
    { name: "homeserver", label: "Homeserver URL", secret: false, required: true },
    { name: "language", label: "Language", secret: false, required: false, default: "en_US" },
    { name: "note", label: "Note", secret: false, required: false },
  ];
  const s = setup({ kind: "matrix", fields });
  try {
    await assert.rejects(
      s.manager.add(
        { kind: "matrix", name: "M", secrets: { botToken: FAKE_TOKEN } },
        null,
        new AbortController().signal,
      ),
      (err: unknown) => err instanceof BridgeStoreError && /Homeserver URL/.test(err.message),
    );
    const { bridge } = await s.add({ homeserver: " https://m.example ", stray: "x" });
    assert.deepEqual(bridge.config, { homeserver: "https://m.example", language: "en_US" });
    assert.deepEqual(s.app.checkedConfig.at(-1), { homeserver: "https://m.example", language: "en_US" });
    assert.deepEqual(bridge.secretRefs, ["botToken"], "an optional secret left out isn't saved");
    assert.deepEqual(s.manager.apps(), [{ kind: "matrix", fields, webhook: false }]);

    // A check with new settings replaces them; one without keeps them.
    const opened = s.app.nextConnection();
    const checked = await s.manager.check(
      bridge.id,
      new AbortController().signal,
      { appSecret: "s3cret-value" },
      {
        homeserver: "https://other.example",
      },
    );
    (await opened).emit({ kind: "ready" });
    assert.deepEqual(checked.config, { homeserver: "https://other.example", language: "en_US" });
    assert.deepEqual(checked.secretRefs, ["botToken", "appSecret"]);
    const again = await s.manager.check(bridge.id, new AbortController().signal);
    assert.deepEqual(again.config, checked.config);

    const routed = await bridgeRoute(
      s.manager,
      s.store,
      { person: { kind: "local" }, ownerId: null, seesBot: () => true } as Parameters<typeof bridgeRoute>[2],
      "GET",
      ["apps"],
      undefined,
      new AbortController().signal,
    );
    assert.deepEqual(routed, { status: 200, body: s.manager.apps() });
  } finally {
    await s.cleanup();
  }
});

test("factories without declared fields ask for each secret, as before", async () => {
  const s = setup({ kind: "telegram" });
  try {
    assert.deepEqual(s.manager.apps(), [
      {
        kind: "telegram",
        fields: [{ name: "botToken", label: "botToken", secret: true, required: true }],
        webhook: false,
      },
    ]);
    const { bridge } = await s.add();
    assert.equal(bridge.config, undefined);
    assert.equal(s.manager.view(bridge).webhookUrl, undefined);
  } finally {
    await s.cleanup();
  }
});

test("adapters get a small saved state that survives restarts and goes with the bridge", async () => {
  const s = setup({ publicUrl: "https://bots.example.test" });
  try {
    const { bridge } = await s.add();
    const host = s.app.hosts.at(-1);
    assert.ok(host);
    assert.equal(host.publicUrl, "https://bots.example.test");
    assert.equal(host.state.get(), undefined);
    host.state.set({ nextBatch: "s72_1", lastInbound: { "chat-1": 5 } });
    const reopened = new BridgeStore(s.dir, new MemorySecretStore());
    assert.deepEqual(reopened.stateOf(bridge.id), { nextBatch: "s72_1", lastInbound: { "chat-1": 5 } });
    assert.throws(() => host.state.set("x".repeat(300 * 1024)), BridgeStoreError);
    const file = join(s.dir, "bridge-state", `${bridge.id}.json`);
    assert.ok(existsSync(file));
    await s.manager.remove(bridge.id);
    assert.equal(existsSync(file), false);
  } finally {
    await s.cleanup();
  }
});

test("webhook apps are unavailable without an https public URL, with a plain reason (#357)", async () => {
  for (const [publicUrl, open] of [
    [undefined, false],
    ["http://bots.example.test", false],
    ["https://bots.example.test", true],
  ] as const) {
    const s = setup({ webhook: true, ...(publicUrl ? { publicUrl } : {}) });
    try {
      const [app] = s.manager.apps();
      assert.equal(app?.unavailable === undefined, open, String(publicUrl));
      if (!open) assert.match(app?.unavailable ?? "", /^WhatsApp needs .*HTTPS.*GATEWAY_PUBLIC_URL/);
    } finally {
      await s.cleanup();
    }
  }
  const plain = setup({ kind: "matrix" });
  try {
    assert.equal(plain.manager.apps()[0]?.unavailable, undefined, "apps that don't receive webhooks are always open");
  } finally {
    await plain.cleanup();
  }
});

test("POST /bridges/apps/:kind/link returns the app's QR code as a data URL; 404 for apps without one (#357)", async () => {
  const s = setup({ kind: "signal" });
  try {
    const route = (kind: string, body: unknown) =>
      bridgeRoute(
        s.manager,
        s.store,
        { person: { kind: "local" }, ownerId: null, seesBot: () => true } as Parameters<typeof bridgeRoute>[2],
        "POST",
        ["apps", kind, "link"],
        body,
        new AbortController().signal,
      );
    assert.equal((await route("signal", { config: {} })).status, 404, "a factory without linkQr");
    const seen: Record<string, string>[] = [];
    const factories = (s.manager as unknown as { factories: Map<string, AdapterFactory> }).factories;
    const f = factories.get("signal");
    assert.ok(f);
    f.linkQr = async (config) => {
      seen.push({ ...config });
      return new Uint8Array([137, 80, 78, 71]);
    };
    const ok = await route("signal", { config: { serverUrl: "http://signal-cli:8080", number: "+447700900123" } });
    assert.deepEqual(ok, { status: 200, body: { qr: "data:image/png;base64,iVBORw==" } });
    assert.deepEqual(seen, [{ serverUrl: "http://signal-cli:8080", number: "+447700900123" }]);
    assert.equal((await route("signal", { config: { serverUrl: 1 } })).status, 400);
    assert.equal((await route("matrix", {})).status, 404);
  } finally {
    await s.cleanup();
  }
});
