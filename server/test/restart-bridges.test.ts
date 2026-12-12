// Bridged runs across a restart (#372, FR-RUN-6): a run whose message came from a chat is resumed after a crash and
// its reply streams back to that chat, as does the reply of a run resumed by an orphaned card answered there (#370).
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { BridgeManager } from "../src/bridges/manager.ts";
import { gatewaySink } from "../src/bridges/sink.ts";
import { BridgeStore } from "../src/bridges/store.ts";
import { MemorySecretStore } from "../src/secrets.ts";
import type { Bridge, BridgeEvent } from "../src/types.ts";
import { FAKE_TOKEN, FakeApp, type FakeConnection } from "./fakes/bridge.ts";
import { lastOf, RestartHarness, type Running, until } from "./support/restart.ts";

async function waitFor(check: () => boolean, what: string, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

const RESUMED_REPLY = "You said: Your last reply was cut off";

/**
 * The restart harness with a bridge wired as main.ts wires it: the fake app, the gateway sink and the resumed-run
 * subscription. The bridge's records and cards are on the harness's data dir, so they survive a restart.
 */
function bridgeHarness() {
  const app = new FakeApp();
  app.limits = { textLength: 2000, editIntervalMs: 10, canEdit: true, fileBytes: 0 };
  const secrets = new MemorySecretStore();
  const live: { manager?: BridgeManager; store?: BridgeStore } = {};
  const h: RestartHarness = new RestartHarness((r: Running) => {
    const store = new BridgeStore(h.dir, secrets);
    live.store = store;
    const manager = new BridgeManager({
      store,
      factories: [app.factory("telegram")],
      sink: gatewaySink({
        bots: () => r.bots.list(),
        seesBot: () => true,
        sendMessage: (botId, text, threadId, authorId, extra) =>
          r.gateway
            .sendMessage(botId, text, undefined, threadId, [], authorId, extra)
            .then(({ entry, done }) => ({ runId: entry.runId ?? "", done })),
        subscribe: (botId, l) => r.store.subscribe(botId, l),
        minEditMs: 0,
        answerApproval: (botId, entryId, decision) => r.gateway.answerApproval(botId, entryId, decision),
        approval: (botId, entryId) => {
          const body = r.store.get(botId, entryId)?.body;
          return body?.kind === "approval" ? body : undefined;
        },
        cardsFile: join(h.dir, "bridge-cards.json"),
      }),
      backoff: { minMs: 5, maxMs: 40, random: () => 0 },
    });
    live.manager = manager;
    manager.startAll();
    r.gateway.subscribeResumes((run) => manager.followResumed(run));
  });
  let conn: FakeConnection | undefined;
  let ids = 0;
  const manager = () => {
    if (!live.manager) throw new Error("Not started.");
    return live.manager;
  };
  return {
    h,
    app,
    /** The first start: a bridge with chat c1 linked to Nova. */
    async first(): Promise<{ r: Running; bridge: Bridge }> {
      const r = await h.start();
      const opened = app.nextConnection();
      const bridge = await manager().add(
        { kind: "telegram", name: "T", secrets: { botToken: FAKE_TOKEN }, allow: ["u-ann"] },
        null,
        new AbortController().signal,
      );
      live.store?.link(bridge.id, { chatId: "c1", botId: "nova" });
      conn = await opened;
      conn.emit({ kind: "ready" });
      return { r, bridge };
    },
    /** A later start: the bridge reconnects from its saved record. */
    async again(): Promise<Running> {
      const opened = app.nextConnection();
      const r = await h.start();
      conn = await opened;
      conn.emit({ kind: "ready" });
      return r;
    },
    say(text: string) {
      conn?.emit({ kind: "message", id: `m${++ids}`, chatId: "c1", userId: "u-ann", text, at: 0 });
    },
    press(payload: string) {
      conn?.emit({
        kind: "button",
        id: `b${++ids}`,
        chatId: "c1",
        userId: "u-ann",
        payload,
        at: 0,
      } satisfies BridgeEvent);
    },
    /** Everything posted or edited into c1, in order. */
    chat(): string[] {
      return [
        ...app.sent.filter((s) => s.chatId === "c1").map((s) => s.message.text),
        ...app.edits.filter((e) => e.ref.chatId === "c1").map((e) => e.message.text),
      ];
    },
    async stop(): Promise<void> {
      await live.manager?.stopAll();
    },
  };
}

test("restart: a bridged run cut off by a crash is resumed and its reply streams back to the chat", async () => {
  const b = bridgeHarness();
  try {
    const { r } = await b.first();
    b.say("/hang-text");
    await until(r, (es) => es.some((e) => e.body.kind === "assistant_text"), "the half reply");
    const asked = lastOf(r.entries(), "user_message")?.body;
    assert.ok(asked?.kind === "user_message" && asked.via?.chatId === "c1", "the message keeps its chat");
    await b.stop();
    await b.h.crash();

    const r2 = await b.again();
    await r2.gateway.resumeLeftovers();
    const resumed = lastOf(r2.entries(), "run");
    assert.ok(resumed?.body.kind === "run" && resumed.body.resumes !== undefined && resumed.body.state === "finished");
    await waitFor(() => b.chat().some((t) => t.includes(RESUMED_REPLY)), "the resumed reply in the chat");
  } finally {
    await b.stop();
    await b.h.cleanup();
  }
});

test("restart: an orphaned card answered from the chat resumes the run, and its reply reaches the chat", async () => {
  const b = bridgeHarness();
  try {
    const { r } = await b.first();
    b.say("/tool");
    await waitFor(() => b.app.sent.some((s) => (s.message.buttons?.length ?? 0) > 0), "the card in the chat");
    const card = b.app.sent.find((s) => (s.message.buttons?.length ?? 0) > 0);
    const approve = card?.message.buttons?.[0]?.payload ?? "";
    await until(r, (es) => es.some((e) => e.body.kind === "approval"), "the card");
    await b.stop();
    await b.h.crash();

    const r2 = await b.again();
    await r2.gateway.resumeLeftovers();
    const waiting = lastOf(r2.entries(), "approval")?.body;
    assert.ok(waiting?.kind === "approval" && waiting.state === "pending" && waiting.orphaned, "the card still waits");

    b.press(approve);
    await until(
      r2,
      (es) => {
        const run = lastOf(es, "run")?.body;
        return run?.kind === "run" && run.resumes !== undefined && run.state === "finished";
      },
      "the resumed run",
    );
    await waitFor(() => b.chat().some((t) => t.includes(RESUMED_REPLY)), "the resumed reply in the chat");
    await waitFor(() => b.chat().some((t) => /Approval 1:.*\n\nApproved/.test(t)), "the card showing its answer");
  } finally {
    await b.stop();
    await b.h.cleanup();
  }
});
