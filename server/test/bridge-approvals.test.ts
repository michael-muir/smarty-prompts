// Bridge approvals (#321): cards posted with buttons and an `approve N` / `deny N` line, answered by a press or a
// reply from someone who may answer the run, refused for anyone else, and updated however they were answered.
// Offline: the real gateway with the fake provider ("/tool" asks for an approval) and the fake app.
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BotRegistry } from "../src/bots.ts";
import {
  BridgeCards,
  CARD_TTL_MS,
  cardMessage,
  notWaiting,
  parseAnswer,
  resultMessage,
} from "../src/bridges/approvals.ts";
import { BridgeManager } from "../src/bridges/manager.ts";
import { mayAnswerRun } from "../src/bridges/people.ts";
import { gatewaySink } from "../src/bridges/sink.ts";
import { BridgeStore } from "../src/bridges/store.ts";
import { LocalFolderComputers } from "../src/computer.ts";
import { Gateway } from "../src/gateway.ts";
import { FakeProvider } from "../src/providers/fake.ts";
import type { ProviderRegistry } from "../src/providers/index.ts";
import { MemorySecretStore } from "../src/secrets.ts";
import { TranscriptStore } from "../src/transcript.ts";
import type { BridgeEvent, EntryBody, ProviderId } from "../src/types.ts";
import { FAKE_TOKEN, FakeApp } from "./fakes/bridge.ts";

async function waitFor(check: () => boolean, what: string, ms = 3000): Promise<void> {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 2));
  }
}

const card: Extract<EntryBody, { kind: "approval" }> = {
  kind: "approval",
  tool: "Bash",
  summary: "Running echo hello",
  input: { command: "echo hello" },
  state: "pending",
};

test("a card renders as buttons with opaque payloads plus a text answer, and as its result", () => {
  const m = cardMessage(card, 3, { approve: "ap_x", deny: "ap_y" });
  assert.match(m.text, /Approval 3:.*Running echo hello/);
  assert.match(m.text, /`approve 3` or `deny 3`/);
  assert.deepEqual(
    m.buttons?.map((b) => [b.label, b.payload, b.style]),
    [
      ["Approve", "ap_x", "primary"],
      ["Deny", "ap_y", "danger"],
    ],
  );
  const done = resultMessage({ ...card, state: "denied", reason: "not now" }, 3);
  assert.match(done.text, /Denied: not now\.$/);
  assert.deepEqual(done.buttons, []);
  assert.match(resultMessage({ ...card, state: "expired" }, 1).text, /No longer waiting\.$/);
});

test("text answers: approve N and deny N with a reason; anything else is a message", () => {
  assert.deepEqual(parseAnswer("approve 2"), { n: 2, allow: true, reason: "" });
  assert.deepEqual(parseAnswer("  Deny #12: not today "), { n: 12, allow: false, reason: "not today" });
  assert.equal(parseAnswer("approve the plan"), undefined);
  assert.equal(parseAnswer("please approve 2"), undefined);
});

test("who may answer: anyone without accounts; else the run's starter, or owners and admins on a shared bot", () => {
  const base = { accounts: true, personId: "ann", starter: "ann", role: "member", botShared: false } as const;
  assert.equal(mayAnswerRun({ ...base, accounts: false, personId: undefined, role: undefined }), true);
  assert.equal(mayAnswerRun(base), true);
  assert.equal(mayAnswerRun({ ...base, personId: "bob" }), false);
  assert.equal(mayAnswerRun({ ...base, personId: "bob", role: "admin" }), false);
  assert.equal(mayAnswerRun({ ...base, personId: "bob", role: "admin", botShared: true }), true);
  assert.equal(mayAnswerRun({ ...base, starter: undefined, personId: "bob" }), true);
  assert.equal(mayAnswerRun({ ...base, personId: undefined, role: undefined }), false);
});

/**
 * A bridge on the real gateway; u-ann (acct-ann) and u-bob (acct-bob) allowed, chat c1 linked to Nova. Its cards are
 * saved to a file, and `restart` starts the bridge core again over the same files, as after a gateway restart.
 */
async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "bridge-approvals-"));
  const bots = new BotRegistry(dir, [
    { id: "nova", name: "Nova", provider: "fake", avatar: { shape: "circle", color: "amber" } },
  ]);
  let transcript = new TranscriptStore(dir);
  const providers: ProviderRegistry = new Map<ProviderId, FakeProvider>([["fake", new FakeProvider(1)]]);
  let gateway = new Gateway(bots, transcript, providers, new LocalFolderComputers(dir));
  const app = new FakeApp();
  app.limits = { textLength: 500, editIntervalMs: 10, canEdit: true, fileBytes: 0 };
  const secrets = new MemorySecretStore();
  const store = new BridgeStore(dir, secrets);
  const cardsFile = join(dir, "bridge-cards.json");
  const newManager = (st: BridgeStore) =>
    new BridgeManager({
      store: st,
      factories: [app.factory("telegram")],
      sink: gatewaySink({
        bots: () => bots.list(),
        seesBot: () => true,
        sendMessage: (botId, text, threadId, authorId, extra) =>
          gateway
            .sendMessage(botId, text, undefined, threadId, [], authorId, extra)
            .then(({ entry, done }) => ({ runId: entry.runId ?? "", done })),
        subscribe: (botId, l) => transcript.subscribe(botId, l),
        minEditMs: 0,
        // As main.ts does, with the run's author standing in for the gateway's starter.
        mayAnswer: (personId, botId, entryId) => {
          const runId = transcript.get(botId, entryId)?.runId;
          const asked = transcript.list(botId).find((e) => e.runId === runId && e.body.kind === "user_message");
          const starter = asked?.body.kind === "user_message" ? asked.body.authorId : undefined;
          return mayAnswerRun({ accounts: true, personId, starter, role: "member", botShared: false });
        },
        answerApproval: (botId, entryId, decision) => gateway.answerApproval(botId, entryId, decision),
        approval: (botId, entryId) => {
          const body = transcript.get(botId, entryId)?.body;
          return body?.kind === "approval" ? body : undefined;
        },
        cardsFile,
      }),
      backoff: { minMs: 5, maxMs: 40, random: () => 0 },
    });
  let manager = newManager(store);
  const opened = app.nextConnection();
  const bridge = await manager.add(
    { kind: "telegram", name: "T", secrets: { botToken: FAKE_TOKEN }, allow: ["u-ann", "u-bob"] },
    "acct-owner",
    new AbortController().signal,
  );
  store.link(bridge.id, { chatId: "c1", botId: "nova" });
  store.claim(bridge.id, "u-ann", "acct-ann");
  store.claim(bridge.id, "u-bob", "acct-bob");
  let conn = await opened;
  conn.emit({ kind: "ready" });
  /**
   * Stops the bridge core and starts a new one over the same files: the cards are known only from the file. With
   * `gatewayToo`, the gateway starts again as well, so its pending cards are expired, as after a crash.
   */
  const restart = async (gatewayToo: boolean) => {
    // A crash doesn't get to write the cards' results: keep the file as the old core left it.
    const saved = `${cardsFile}.before`;
    copyFileSync(cardsFile, saved);
    await manager.stopAll();
    if (gatewayToo) {
      await gateway.shutdown();
      transcript = new TranscriptStore(dir);
      gateway = new Gateway(bots, transcript, providers, new LocalFolderComputers(dir));
    }
    copyFileSync(saved, cardsFile);
    const reopened = app.nextConnection();
    manager = newManager(new BridgeStore(dir, secrets));
    manager.startAll();
    conn = await reopened;
    conn.emit({ kind: "ready" });
  };
  let ids = 0;
  const say = (text: string, userId = "u-ann") =>
    conn.emit({ kind: "message", id: `m${++ids}`, chatId: "c1", userId, text, at: 0 });
  const press = (payload: string, userId = "u-ann") =>
    conn.emit({ kind: "button", id: `b${++ids}`, chatId: "c1", userId, payload, at: 0 } satisfies BridgeEvent);
  const approval = () => transcript.list("nova").find((e) => e.body.kind === "approval");
  const state = () => {
    const b = approval()?.body;
    return b?.kind === "approval" ? b.state : undefined;
  };
  const posted = () => app.sent.find((s) => s.message.buttons?.length);
  const cleanup = async () => {
    await gateway.shutdown();
    await manager.stopAll();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  };
  const approvals = () => transcript.list("nova").flatMap((e) => (e.body.kind === "approval" ? [e.body] : []));
  return {
    app,
    approvals,
    gateway: () => gateway,
    bridge,
    say,
    press,
    approval,
    state,
    posted,
    restart,
    cardsFile,
    cleanup,
  };
}

test("a press of Approve from the person who started the run answers the card, and the card shows the result", async () => {
  const s = await setup();
  try {
    s.say("/tool");
    await waitFor(() => s.posted() !== undefined, "the card");
    const buttons = s.posted()?.message.buttons ?? [];
    const entryId = s.approval()?.id ?? "";
    assert.ok(
      buttons.every((b) => !b.payload.includes(entryId) && !b.payload.includes("nova")),
      "opaque payloads",
    );
    s.press(buttons[0]?.payload ?? "");
    await waitFor(() => s.state() === "approved", "the answer");
    await waitFor(() => s.app.edits.some((e) => /Approved\.$/.test(e.message.text)), "the card's result");
    const edited = s.app.edits.find((e) => /Approved\.$/.test(e.message.text));
    assert.deepEqual(edited?.message.buttons, []);
    // The old button does nothing now.
    s.press(buttons[1]?.payload ?? "");
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(s.state(), "approved");
  } finally {
    await s.cleanup();
  }
});

test("deny N with a reason answers by text; an unknown number gets a short reply", async () => {
  const s = await setup();
  try {
    s.say("/tool");
    await waitFor(() => s.posted() !== undefined, "the card");
    s.say("approve 9");
    await waitFor(() => s.app.sent.some((m) => m.message.text === "There's no approval 9 waiting here."), "the reply");
    s.say("deny 1 not now");
    await waitFor(() => s.state() === "denied", "the denial");
    const b = s.approval()?.body;
    assert.equal(b?.kind === "approval" ? b.reason : undefined, "not now");
    await waitFor(() => s.app.edits.some((e) => /Denied: not now\.$/.test(e.message.text)), "the card's result");
  } finally {
    await s.cleanup();
  }
});

test("someone who may not answer the run is refused silently; a card answered in the app updates in the chat", async () => {
  const s = await setup();
  try {
    s.say("/tool");
    await waitFor(() => s.posted() !== undefined, "the card");
    const sentBefore = s.app.sent.length;
    s.press(s.posted()?.message.buttons?.[0]?.payload ?? "", "u-bob");
    s.say("approve 1", "u-bob");
    s.press(s.posted()?.message.buttons?.[0]?.payload ?? "", "stranger");
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(s.state(), "pending");
    const replies = s.app.sent.slice(sentBefore).map((m) => m.message.text);
    assert.ok(!replies.some((t) => /approval|access/i.test(t)), `no reply to a refusal: ${replies.join(" | ")}`);
    // Answered in the app instead.
    assert.equal(s.gateway().answerApproval("nova", s.approval()?.id ?? "", { allow: false, reason: "" }), true);
    await waitFor(() => s.app.edits.some((e) => /Denied\.$/.test(e.message.text)), "the card's result");
  } finally {
    await s.cleanup();
  }
});

test("after a restart, a saved card's button and `approve N` still answer it while it waits (#345)", async () => {
  const s = await setup();
  try {
    s.say("/tool");
    await waitFor(() => s.posted() !== undefined, "the card");
    await waitFor(() => readFileSync(s.cardsFile, "utf8").includes('"ref"'), "the card saved with its post");
    const payload = s.posted()?.message.buttons?.[0]?.payload ?? "";
    const saved = readFileSync(s.cardsFile, "utf8");
    assert.ok(!saved.includes("echo hello") && !saved.includes("Running"), "no card content in the file");
    await s.restart(false);
    assert.equal(s.state(), "pending");
    s.press(payload);
    await waitFor(() => s.state() === "approved", "the press answers the card");
    // Numbers carry on after a restart: the next card in this chat is 2, and `deny 2` answers it.
    s.say("/tool");
    await waitFor(() => s.app.sent.some((m) => /Approval 2:/.test(m.message.text)), "the second card");
    s.say("deny 2 later");
    await waitFor(() => s.approvals()[1]?.state === "denied" && s.approvals()[1]?.reason === "later", "deny 2");
  } finally {
    await s.cleanup();
  }
});

test("after a gateway restart, an expired card's button and `approve N` say so, and its buttons go (#345)", async () => {
  const s = await setup();
  try {
    s.say("/tool");
    await waitFor(() => s.posted() !== undefined, "the card");
    await waitFor(() => readFileSync(s.cardsFile, "utf8").includes('"ref"'), "the card saved with its post");
    const ref = s.posted();
    const payload = ref?.message.buttons?.[1]?.payload ?? "";
    await s.restart(true);
    assert.equal(s.state(), "expired", "the new gateway closed the old card");
    const editsBefore = s.app.edits.length;
    s.press(payload);
    await waitFor(() => s.app.sent.some((m) => m.message.text === notWaiting(1, "expired")), "the press's reply");
    await waitFor(
      () =>
        s.app.edits.slice(editsBefore).some((e) => /No longer waiting: The run was stopped\.$/.test(e.message.text)),
      "the card edited",
    );
    assert.deepEqual(s.app.edits.at(-1)?.message.buttons, []);
    s.say("approve 1");
    await waitFor(
      () => s.app.sent.filter((m) => m.message.text === "Approval 1 is no longer waiting.").length === 2,
      "the text answer's reply",
    );
    assert.equal(
      s.app.edits.slice(editsBefore).filter((e) => /No longer waiting/.test(e.message.text)).length,
      1,
      "the card is edited once",
    );
  } finally {
    await s.cleanup();
  }
});

test("a card answered already says so when pressed again", async () => {
  const s = await setup();
  try {
    s.say("/tool");
    await waitFor(() => s.posted() !== undefined, "the card");
    const [approve, deny] = s.posted()?.message.buttons ?? [];
    s.press(approve?.payload ?? "");
    await waitFor(() => s.state() === "approved", "the answer");
    s.press(deny?.payload ?? "");
    await waitFor(() => s.app.sent.some((m) => m.message.text === "Approval 1 was already approved."), "the reply");
    assert.equal(s.state(), "approved");
  } finally {
    await s.cleanup();
  }
});

test("saved cards are forgotten after a week; a broken file is set aside", () => {
  const dir = mkdtempSync(join(tmpdir(), "bridge-cards-"));
  try {
    let now = 0;
    const file = join(dir, "cards.json");
    const reply = {
      send: async () => ({ chatId: "c", id: "m1" }),
      edit: async () => {},
      limits: { textLength: 100, editIntervalMs: 0, canEdit: true, fileBytes: 0 },
      signal: new AbortController().signal,
    };
    const cards = new BridgeCards({ file, now: () => now });
    cards.seen(
      { id: "e1", botId: "nova", runId: "r1", at: 0, body: card } as unknown as Parameters<BridgeCards["seen"]>[0],
      { bridgeId: "b", chatId: "c", botId: "nova", reply },
    );
    assert.equal(new BridgeCards({ file, now: () => now }).byNumber("b", "c", 1)?.entryId, "e1");
    now = CARD_TTL_MS + 1;
    assert.equal(new BridgeCards({ file, now: () => now }).byNumber("b", "c", 1), undefined);
    rmSync(file);
    copyFileSync(new URL(import.meta.url), file);
    assert.equal(new BridgeCards({ file, now: () => now }).byNumber("b", "c", 1), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
