// WhatsApp bridge (#352): public URL, webhook handshake and signatures, inbound mapping, replies, buttons, media, the
// 24-hour window with its template, read receipts and rate limits, against a fake Cloud API. Offline.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BridgeAuthError, BridgeError, RetryAfterError, WindowClosedError } from "../src/bridges/adapter.ts";
import { BridgeManager, type Delivery, HELD_PREFIX } from "../src/bridges/manager.ts";
import { BridgeStore } from "../src/bridges/store.ts";
import {
  NEEDS_PUBLIC_URL,
  NEEDS_TEMPLATE,
  toWhatsApp,
  WHATSAPP_LIMITS,
  WhatsAppAdapter,
  WINDOW_MS,
  whatsappFactory,
  whatsappInbound,
  whatsappSignature,
} from "../src/bridges/whatsapp.ts";
import { MemorySecretStore } from "../src/secrets.ts";
import type { Bridge, BridgeEvent, WebhookRequest } from "../src/types.ts";
import { type FakeWhatsApp, startFakeWhatsApp, WA_PHONE, WA_SECRET, WA_TOKEN } from "./fakes/whatsapp.ts";

const PUBLIC = "https://bots.example.com";
const SECRETS = { accessToken: WA_TOKEN, appSecret: WA_SECRET };
const CONFIG = { phoneNumberId: WA_PHONE, verifyToken: "open sesame", template: "reply_waiting" };
const ANN = "15550001111";

async function waitFor(check: () => boolean, what: string, ms = 3000): Promise<void> {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

async function withWhatsApp(fn: (wa: FakeWhatsApp) => Promise<void>): Promise<void> {
  const wa = await startFakeWhatsApp();
  try {
    await fn(wa);
  } finally {
    await wa.close();
  }
}

const bridge = (config: Record<string, string> = CONFIG): Bridge => ({
  id: "wa1",
  ownerId: null,
  visibility: "private",
  kind: "whatsapp",
  name: "Phone",
  secretRefs: [],
  allow: [ANN],
  links: [],
  config,
  createdAt: 0,
});

function memoryHost(publicUrl: string | undefined = PUBLIC) {
  let value: unknown;
  const set = (v: unknown) => {
    value = v;
  };
  return { state: { get: () => value, set }, publicUrl };
}

/** A Meta webhook body with these messages for our number. */
function payload(messages: Record<string, unknown>[], phone = WA_PHONE): Record<string, unknown> {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "waba",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: { display_phone_number: "15550100", phone_number_id: phone },
              contacts: [{ wa_id: ANN, profile: { name: "Ann" } }],
              messages,
            },
          },
        ],
      },
    ],
  };
}

const text = (id: string, body: string) => ({ from: ANN, id, timestamp: "1700000000", type: "text", text: { body } });

function signed(body: unknown, secret = WA_SECRET): WebhookRequest {
  const raw = new TextEncoder().encode(JSON.stringify(body));
  return {
    method: "POST",
    headers: { "x-hub-signature-256": whatsappSignature(raw, secret) },
    query: {},
    body: raw,
  };
}

function open(wa: FakeWhatsApp, clock = { t: 1_000_000 }, host = memoryHost()) {
  const adapter = new WhatsAppAdapter(
    bridge(),
    SECRETS,
    { publicUrl: PUBLIC, apiBase: wa.apiBase, now: () => clock.t },
    host,
  );
  const controller = new AbortController();
  const events: BridgeEvent[] = [];
  const done = adapter.connect(controller.signal, (e) => events.push(e));
  return { adapter, controller, events, done, clock, host };
}

test("declares its fields and receives at the shared webhook; limits: no edits, 3 buttons of 20", () => {
  const f = whatsappFactory({ publicUrl: PUBLIC });
  assert.equal(f.kind, "whatsapp");
  assert.equal(f.webhook, true);
  assert.deepEqual(f.secretNames, ["accessToken", "appSecret"]);
  const fields = f.fields ?? [];
  assert.deepEqual(
    fields.map((x) => [x.name, x.secret, x.required]),
    [
      ["phoneNumberId", false, true],
      ["accessToken", true, true],
      ["appSecret", true, true],
      ["verifyToken", false, true],
      ["template", false, false],
      ["templateLanguage", false, false],
    ],
  );
  assert.equal(WHATSAPP_LIMITS.canEdit, false);
  assert.equal(WHATSAPP_LIMITS.textLength, 4096);
  assert.equal(WHATSAPP_LIMITS.buttons, 3);
  assert.equal(WHATSAPP_LIMITS.buttonTitle, 20);
});

test("refuses to check or connect without an https public URL", async () => {
  const signal = new AbortController().signal;
  for (const publicUrl of [undefined, "http://bots.example.com"]) {
    await assert.rejects(whatsappFactory({ publicUrl }).check(SECRETS, signal, CONFIG), { message: NEEDS_PUBLIC_URL });
    const host = { state: { get: () => undefined, set: () => {} }, publicUrl };
    const adapter = new WhatsAppAdapter(bridge(), SECRETS, { publicUrl }, host);
    await assert.rejects(
      adapter.connect(signal, () => {}),
      (e: unknown) => e instanceof BridgeAuthError && e.message === NEEDS_PUBLIC_URL,
    );
  }
});

test("check names the number; a refused token is an auth error", async () => {
  await withWhatsApp(async (wa) => {
    const f = whatsappFactory({ publicUrl: PUBLIC, apiBase: wa.apiBase });
    const signal = new AbortController().signal;
    assert.deepEqual(await f.check(SECRETS, signal, CONFIG), { account: "Smarty (+1 555 0100)" });
    assert.equal(wa.calls[0]?.path, `/${WA_PHONE}`);
    await assert.rejects(f.check({ ...SECRETS, accessToken: "wrong" }, signal, CONFIG), BridgeAuthError);
    await assert.rejects(f.check(SECRETS, signal, {}), BridgeError);
  });
});

test("GET verification answers the challenge only with the right verify token", async () => {
  await withWhatsApp(async (wa) => {
    const c = open(wa);
    try {
      const get = (q: Record<string, string>): WebhookRequest => ({
        method: "GET",
        headers: {},
        query: q,
        body: new Uint8Array(),
      });
      const good = { "hub.mode": "subscribe", "hub.verify_token": "open sesame", "hub.challenge": "1158201444" };
      assert.deepEqual(await c.adapter.webhook(get(good)), { status: 200, text: "1158201444" });
      assert.equal((await c.adapter.webhook(get({ ...good, "hub.verify_token": "open" }))).status, 403);
      assert.equal((await c.adapter.webhook(get({ ...good, "hub.mode": "unsubscribe" }))).status, 403);
    } finally {
      c.controller.abort();
      await c.done;
    }
  });
});

test("POSTs are refused unless X-Hub-Signature-256 matches the raw body", async () => {
  await withWhatsApp(async (wa) => {
    const c = open(wa);
    try {
      await waitFor(() => c.events.length === 1, "ready");
      const body = payload([text("wamid.in1", "hi")]);
      const forged = signed(body, "another-secret");
      assert.equal((await c.adapter.webhook(forged)).status, 401);
      const unsigned = { ...signed(body), headers: {} };
      assert.equal((await c.adapter.webhook(unsigned)).status, 401);
      // The same signature over a changed body fails too.
      const good = signed(body);
      const tampered = { ...good, body: new TextEncoder().encode(JSON.stringify(payload([text("x", "evil")]))) };
      assert.equal((await c.adapter.webhook(tampered)).status, 401);
      assert.equal(c.events.length, 1, "nothing reached the core");
      assert.deepEqual(await c.adapter.webhook(good), { status: 200 });
      assert.equal(c.events.length, 2);
    } finally {
      c.controller.abort();
      await c.done;
    }
  });
});

test("text, images, documents and button replies map to events; statuses and other numbers are ignored", () => {
  const events = whatsappInbound(
    payload([
      text("w1", "hello"),
      {
        from: ANN,
        id: "w2",
        timestamp: "1700000001",
        type: "image",
        image: { id: "media-1", mime_type: "image/jpeg", caption: "look" },
      },
      {
        from: ANN,
        id: "w3",
        timestamp: "1700000002",
        type: "document",
        document: { id: "media-2", mime_type: "application/pdf", filename: "a.pdf" },
      },
      {
        from: ANN,
        id: "w4",
        timestamp: "1700000003",
        type: "interactive",
        context: { id: "wamid.card" },
        interactive: { type: "button_reply", button_reply: { id: "ap:1", title: "Approve" } },
      },
      { from: ANN, id: "w5", timestamp: "1700000004", type: "reaction", reaction: { emoji: "ðŸ‘" } },
    ]),
    WA_PHONE,
  );
  assert.deepEqual(events, [
    {
      kind: "message",
      id: "w1",
      chatId: ANN,
      userId: ANN,
      userName: "Ann",
      chatName: "Ann",
      text: "hello",
      at: 1700000000000,
    },
    {
      kind: "message",
      id: "w2",
      chatId: ANN,
      userId: ANN,
      userName: "Ann",
      chatName: "Ann",
      text: "look",
      files: [{ id: "media-1", name: "image.jpeg", size: 0, contentType: "image/jpeg" }],
      at: 1700000001000,
    },
    {
      kind: "message",
      id: "w3",
      chatId: ANN,
      userId: ANN,
      userName: "Ann",
      chatName: "Ann",
      text: "",
      files: [{ id: "media-2", name: "a.pdf", size: 0, contentType: "application/pdf" }],
      at: 1700000002000,
    },
    {
      kind: "button",
      id: "w4",
      chatId: ANN,
      userId: ANN,
      payload: "ap:1",
      message: { chatId: ANN, id: "wamid.card" },
      at: 1700000003000,
    },
  ]);
  assert.deepEqual(whatsappInbound(payload([text("w1", "hi")], "other-number"), WA_PHONE), []);
  const statuses = payload([]);
  assert.deepEqual(whatsappInbound(statuses, WA_PHONE), []);
});

test("inbound messages are marked read with typing; replies go out as text, split, with WhatsApp markup", async () => {
  await withWhatsApp(async (wa) => {
    const c = open(wa);
    try {
      await waitFor(() => c.events.length === 1, "ready");
      await c.adapter.webhook(signed(payload([text("wamid.in1", "hi")])));
      await waitFor(() => wa.calls.some((x) => x.body.status === "read"), "the read receipt");
      const read = wa.calls.find((x) => x.body.status === "read");
      assert.deepEqual(read?.body, {
        messaging_product: "whatsapp",
        status: "read",
        message_id: "wamid.in1",
        typing_indicator: { type: "text" },
      });
      const signal = new AbortController().signal;
      const ref = await c.adapter.send(ANN, { text: `**Done** ~~no~~ ${"x".repeat(5000)}` }, signal);
      const sent = wa.sent();
      assert.equal(sent.length, 2, "split at 4,096");
      const first = sent[0]?.text as { body: string };
      assert.ok(first.body.startsWith("*Done* ~no~"));
      assert.ok(first.body.length <= 4096);
      assert.equal(sent[0]?.to, ANN);
      assert.equal(ref.chatId, ANN);
      await assert.rejects(c.adapter.edit(), BridgeError);
    } finally {
      c.controller.abort();
      await c.done;
    }
  });
});

test("buttons go out as interactive reply buttons; a body over 1,024 characters goes as text", async () => {
  await withWhatsApp(async (wa) => {
    const c = open(wa);
    try {
      await waitFor(() => c.events.length === 1, "ready");
      await c.adapter.webhook(signed(payload([text("wamid.in1", "hi")])));
      const signal = new AbortController().signal;
      const buttons = [
        { label: "Approve", payload: "ap:1" },
        { label: "Deny", payload: "dn:1" },
      ];
      await c.adapter.send(ANN, { text: "Run `ls`? Reply approve 1 or deny 1.", buttons }, signal);
      assert.deepEqual(wa.sent()[0]?.interactive, {
        type: "button",
        body: { text: "Run `ls`? Reply approve 1 or deny 1." },
        action: {
          buttons: [
            { type: "reply", reply: { id: "ap:1", title: "Approve" } },
            { type: "reply", reply: { id: "dn:1", title: "Deny" } },
          ],
        },
      });
      await c.adapter.send(ANN, { text: "y".repeat(1100), buttons }, signal);
      assert.equal(wa.sent()[1]?.type, "text");
    } finally {
      c.controller.abort();
      await c.done;
    }
  });
});

test("files go up to /media, then out by id; downloads resolve the media id, fetched with the token", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wa-files-"));
  try {
    await withWhatsApp(async (wa) => {
      const c = open(wa);
      try {
        await waitFor(() => c.events.length === 1, "ready");
        await c.adapter.webhook(signed(payload([text("wamid.in1", "hi")])));
        writeFileSync(join(dir, "chart.png"), "png");
        writeFileSync(join(dir, "notes.txt"), "notes");
        const signal = new AbortController().signal;
        await c.adapter.send(
          ANN,
          {
            text: "Here",
            files: [
              { name: "chart.png", path: join(dir, "chart.png") },
              { name: "notes.txt", path: join(dir, "notes.txt") },
            ],
          },
          signal,
        );
        const uploads = wa.calls.filter((x) => x.path.endsWith("/media"));
        assert.equal(uploads.length, 2);
        assert.equal(uploads[0]?.body.messaging_product, "whatsapp");
        assert.deepEqual(
          wa.sent().map((m) => m.type),
          ["text", "image", "document"],
        );
        assert.deepEqual(wa.sent()[2]?.document, { id: "media-up-4", filename: "notes.txt" });
        const bytes = await c.adapter.download({ id: "media-9", name: "a.txt", size: 0 }, signal);
        assert.equal(Buffer.from(bytes).toString(), "contents of media-9");
      } finally {
        c.controller.abort();
        await c.done;
      }
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("outside 24 hours send refuses and only the template goes out; without a template windowNotice throws", async () => {
  await withWhatsApp(async (wa) => {
    const c = open(wa);
    try {
      await waitFor(() => c.events.length === 1, "ready");
      const signal = new AbortController().signal;
      // Never wrote: closed.
      await assert.rejects(c.adapter.send(ANN, { text: "hi" }, signal), WindowClosedError);
      await c.adapter.webhook(signed(payload([text("wamid.in1", "hi")])));
      assert.deepEqual(c.host.state.get(), { lastIn: { [ANN]: 1_000_000 } }, "kept with the bridge's state");
      await c.adapter.send(ANN, { text: "within" }, signal);
      c.clock.t += WINDOW_MS;
      await assert.rejects(c.adapter.send(ANN, { text: "late" }, signal), WindowClosedError);
      await c.adapter.windowNotice(ANN, signal);
      const sent = wa.sent();
      assert.equal(sent.length, 2);
      assert.deepEqual(sent[1]?.template, { name: "reply_waiting", language: { code: "en_US" } });
      assert.equal(sent[1]?.type, "template");

      // A new adapter (a restart) reads the window times back.
      const again = new WhatsAppAdapter(
        bridge({ phoneNumberId: WA_PHONE, verifyToken: "v" }),
        SECRETS,
        { publicUrl: PUBLIC, apiBase: wa.apiBase, now: () => 1_000_000 + 60_000 },
        c.host,
      );
      assert.equal(again.windowOpen(ANN), true);
      await assert.rejects(again.windowNotice(ANN, signal), { message: NEEDS_TEMPLATE });
    } finally {
      c.controller.abort();
      await c.done;
    }
  });
});

test("429, 130429 and 131056 become RetryAfterError; 131047 a closed window; 190 an auth error", async () => {
  await withWhatsApp(async (wa) => {
    const c = open(wa);
    try {
      await waitFor(() => c.events.length === 1, "ready");
      await c.adapter.webhook(signed(payload([text("wamid.in1", "hi")])));
      const signal = new AbortController().signal;
      // The read receipt goes out in the background; let it land so it can't take an injected failure.
      await waitFor(() => wa.calls.some((x) => x.body.status === "read"), "the read receipt");
      const send = () => c.adapter.send(ANN, { text: "x" }, signal);
      wa.failWith("messages", { status: 429, code: 0, retryAfter: 3 });
      await assert.rejects(send(), (e: unknown) => e instanceof RetryAfterError && e.retryAfterMs === 3000);
      wa.failWith("messages", { status: 400, code: 130429 });
      await assert.rejects(send(), (e: unknown) => e instanceof RetryAfterError && e.retryAfterMs === 1000);
      wa.failWith("messages", { status: 400, code: 131056 });
      await assert.rejects(send(), (e: unknown) => e instanceof RetryAfterError && e.retryAfterMs === 6000);
      wa.failWith("messages", { status: 400, code: 131047 });
      await assert.rejects(send(), WindowClosedError);
      wa.failWith("messages", { status: 401, code: 190 });
      await assert.rejects(send(), BridgeAuthError);
      await send();
    } finally {
      c.controller.abort();
      await c.done;
    }
  });
});

test("through the manager: a webhook reaches the bot, and a held reply goes out when the person writes again", async () => {
  await withWhatsApp(async (wa) => {
    const dir = mkdtempSync(join(tmpdir(), "wa-manager-"));
    const clock = { t: 5_000_000 };
    const delivered: Delivery[] = [];
    const store = new BridgeStore(dir, new MemorySecretStore());
    const manager = new BridgeManager({
      store,
      factories: [whatsappFactory({ publicUrl: PUBLIC, apiBase: wa.apiBase, now: () => clock.t })],
      sink: {
        visibleBots: () => [{ id: "nova", name: "Nova" }],
        message: async (d) => {
          delivered.push(d);
        },
      },
      now: () => clock.t,
      publicUrl: PUBLIC,
    });
    try {
      const b = await manager.add(
        { kind: "whatsapp", name: "Phone", secrets: SECRETS, config: CONFIG, allow: [ANN] },
        null,
        new AbortController().signal,
      );
      assert.equal(b.account, "Smarty (+1 555 0100)");
      assert.equal(b.config?.templateLanguage, "en_US", "default filled");
      store.link(b.id, { chatId: ANN, botId: "nova" });
      await waitFor(() => manager.status(b.id).state === "connected", "connected");
      assert.equal(manager.view(store.get(b.id) ?? b).webhookUrl, `${PUBLIC}/bridges/${b.id}/whatsapp/webhook`);

      assert.equal((await manager.webhook(b.id, "whatsapp", signed(payload([text("wamid.a", "hi")])))).status, 200);
      await waitFor(() => delivered.length === 1, "the delivery");
      assert.equal(delivered[0]?.event.text, "hi");

      // A day later the bot finishes: the reply is held and only the template goes out.
      clock.t += WINDOW_MS + 1;
      const ref = await manager.send(b.id, ANN, { text: "Report ready" });
      assert.ok(ref.id.startsWith(HELD_PREFIX));
      await waitFor(() => wa.sent().some((m) => m.type === "template"), "the template");
      assert.equal(wa.sent().filter((m) => m.type === "text").length, 0, "no free-form text outside the window");

      // The person writes again: the held reply goes first, then the message reaches the bot.
      await manager.webhook(b.id, "whatsapp", signed(payload([text("wamid.b", "show me")])));
      await waitFor(() => delivered.length === 2, "the second delivery");
      assert.deepEqual(
        wa
          .sent()
          .filter((m) => m.type === "text")
          .map((m) => (m.text as { body: string }).body),
        ["Report ready"],
      );
      assert.equal(manager.holding(b.id, ANN), 0);
    } finally {
      await manager.stopAll();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("toWhatsApp turns Markdown into WhatsApp markup", () => {
  assert.equal(toWhatsApp("# Title\n**bold** and ~~gone~~"), "*Title*\n*bold* and ~gone~");
});
