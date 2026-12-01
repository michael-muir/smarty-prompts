// Group chats (#37): the room store's rules, who answers (mentions, the lead, hand-offs), what each bot is told,
// busy bots, Stop, cards answered through the room, and the HTTP routes.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { LoopProvider } from "../src/agent/loop.ts";
import type { ModelRequest } from "../src/agent/model.ts";
import { SessionStore } from "../src/agent/sessions.ts";
import { BotRegistry } from "../src/bots.ts";
import { LocalFolderComputers } from "../src/computer.ts";
import { Gateway } from "../src/gateway.ts";
import { createHttpServer } from "../src/http.ts";
import { Credentials, MemoryKeyStore } from "../src/keys.ts";
import type { ProviderRegistry } from "../src/providers/index.ts";
import { RoomStore, roomLog } from "../src/rooms/store.ts";
import { firstTurns, MAX_MISSED, mentions, roomPrompt } from "../src/rooms/turns.ts";
import { TranscriptStore } from "../src/transcript.ts";
import type { AgentProvider, ProviderId, TranscriptEntry } from "../src/types.ts";
import { calls, fails, ScriptedModel, says, type Turn } from "./support/scripted-model.ts";

const BOTS = [
  { id: "nova", name: "Nova" },
  { id: "pip", name: "Pip" },
  { id: "nova-prime", name: "Nova Prime" },
];

/** A turn that waits until the run is stopped. */
const waits: Turn = async function* (_req, signal) {
  await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
  yield { type: "done" };
};

const avatar = { shape: "star", color: "purple" } as const;

/** Three bots, each on its own provider id with its own scripted model, and a room store. */
function setup(scripts: { nova?: Turn[]; pip?: Turn[]; zed?: Turn[] }) {
  const dir = mkdtempSync(join(tmpdir(), "smarty-rooms-"));
  const ids: Record<"nova" | "pip" | "zed", ProviderId> = { nova: "openai", pip: "xai", zed: "openrouter" };
  const bots = new BotRegistry(dir, [
    { id: "nova", name: "Nova", provider: ids.nova, avatar },
    { id: "pip", name: "Pip", provider: ids.pip, avatar },
    { id: "zed", name: "Zed", provider: ids.zed, avatar },
  ]);
  const store = new TranscriptStore(dir);
  const sessions = new SessionStore(dir);
  const models = {
    nova: new ScriptedModel(scripts.nova ?? [], says("Nova here.")),
    pip: new ScriptedModel(scripts.pip ?? [], says("Pip here.")),
    zed: new ScriptedModel(scripts.zed ?? [], says("Zed here.")),
  };
  const providers: ProviderRegistry = new Map<ProviderId, AgentProvider>(
    (["nova", "pip", "zed"] as const).map((b) => [
      ids[b],
      new LoopProvider({ id: ids[b], adapter: models[b], sessions }),
    ]),
  );
  const gateway = new Gateway(bots, store, providers, new LocalFolderComputers(dir));
  const rooms = new RoomStore(dir);
  gateway.useRooms(rooms);
  return {
    dir,
    bots,
    store,
    gateway,
    rooms,
    models,
    cleanup: () => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
  };
}

type Setup = ReturnType<typeof setup>;

const chat = (t: Setup, roomId: string) => t.store.list(roomLog(roomId));
const said = (t: Setup, roomId: string) =>
  chat(t, roomId).flatMap((e) =>
    e.body.kind === "assistant_text"
      ? [`${e.speaker}: ${e.body.text}`]
      : e.body.kind === "notice"
        ? [`(${e.body.text})`]
        : [],
  );
const lastPrompt = (m: ScriptedModel): string => {
  const req: ModelRequest | undefined = m.requests.at(-1);
  const user = req?.messages.filter((x) => x.role === "user").at(-1);
  return user?.role === "user" ? user.text : "";
};

async function until<T>(get: () => T | undefined, ms = 5000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = get();
    if (v !== undefined) return v;
    if (Date.now() - start > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

// ---------- turns

test("turns: mentions in order, the longest name, and an @ that isn't a mention", () => {
  assert.deepEqual(mentions("@pip then @Nova", BOTS), ["pip", "nova"]);
  assert.deepEqual(mentions("ask @Nova Prime and @Nova", BOTS), ["nova-prime", "nova"], "the longest name wins");
  assert.deepEqual(mentions("@Novak, mail me at pat@pip.org", BOTS), [], "a longer word or an email isn't one");
  assert.deepEqual(mentions("@Pip @pip @PIP!", BOTS), ["pip"]);
  assert.deepEqual(firstTurns("hello all", { botIds: ["nova", "pip"], leadId: "pip" }, BOTS), ["pip"]);
  assert.deepEqual(
    firstTurns("@Nova Prime?", { botIds: ["nova", "pip"], leadId: "pip" }, BOTS),
    ["nova"],
    "only the room's bots count: @Nova inside a non-member's name",
  );
  const many: TranscriptEntry[] = [
    {
      seq: 1,
      updatedSeq: 1,
      id: "a",
      botId: "room-x",
      body: { kind: "user_message", text: "x".repeat(MAX_MISSED + 50) },
      createdAt: 0,
      updatedAt: 0,
    },
  ];
  const prompt = roomPrompt({
    roomName: "Trip",
    self: { id: "nova", name: "Nova" },
    others: [{ id: "pip", name: "Pip" }],
    missed: many,
    names: new Map(),
    ask: "Answer.",
  });
  assert.match(prompt, /\[Group chat "Trip" with the user and Pip\.\]/);
  assert.match(prompt, /earlier messages left out/);
  assert.ok(prompt.length < MAX_MISSED + 300);
});

// ---------- the store

test("rooms store: members, lead and name rules; a deleted bot leaves and passes the lead on", () => {
  const dir = mkdtempSync(join(tmpdir(), "smarty-rooms-store-"));
  try {
    const rooms = new RoomStore(dir);
    const known = new Set(["nova", "pip", "zed"]);
    assert.throws(() => rooms.create({ name: "Solo", botIds: ["nova"] }, known), /at least 2/);
    assert.throws(() => rooms.create({ name: "X", botIds: ["nova", "ghost"] }, known), /no bot ghost/);
    assert.throws(() => rooms.create({ name: " ", botIds: ["nova", "pip"] }, known), /name/);
    assert.throws(() => rooms.create({ name: "X", botIds: ["nova", "pip"], leadId: "zed" }, known), /lead/);
    const r = rooms.create({ name: " Trip ", botIds: ["pip", "nova", "pip"] }, known);
    assert.deepEqual([r.name, r.botIds, r.leadId], ["Trip", ["pip", "nova"], "pip"], "the first bot leads");
    rooms.saveSession(r.id, "pip", { sessionId: "s1" });
    rooms.markSeen(r.id, "pip", 4);
    const moved = rooms.update(r.id, { botIds: ["nova", "zed"] }, known);
    assert.equal(moved.leadId, "nova", "a lead who left passes the lead on");
    assert.deepEqual(moved.sessions, {}, "a bot that left forgets its place");
    rooms.removeBot("nova");
    const after = new RoomStore(dir).get(r.id);
    assert.deepEqual([after?.botIds, after?.leadId], [["zed"], "zed"]);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

// ---------- turn-taking

test("rooms: a message with no mention goes to the lead, which writes in the room as itself", async () => {
  const t = setup({ pip: [says("Pip answers.")] });
  try {
    const room = t.gateway.createRoom({ name: "Trip", botIds: ["nova", "pip"], leadId: "pip" });
    await t.gateway.sendRoomMessage(room.id, "Where should we go?").done;
    assert.deepEqual(said(t, room.id), ["pip: Pip answers."]);
    assert.equal(t.models.nova.requests.length, 0, "the others stay quiet");
    assert.match(lastPrompt(t.models.pip), /Group chat "Trip".*Nova/s);
    assert.match(lastPrompt(t.models.pip), /User: Where should we go\?/);
    assert.match(lastPrompt(t.models.pip), /You lead this group chat/);
    assert.match(t.models.pip.requests[0]?.system ?? "", /hand_off/);
    assert.ok(t.models.pip.requests[0]?.tools.some((x) => x.name === "hand_off"));
    assert.equal(t.store.list("pip").length, 0, "nothing in Pip's own chat");
  } finally {
    t.cleanup();
  }
});

test("rooms: mentioned bots answer in order, each told what the others said since it last spoke", async () => {
  const t = setup({ nova: [says("Nova: Lisbon."), says("Nova again.")], pip: [says("Pip: Porto.")] });
  try {
    const room = t.gateway.createRoom({ name: "Trip", botIds: ["nova", "pip"] });
    await t.gateway.sendRoomMessage(room.id, "@Pip and @Nova, ideas?").done;
    assert.deepEqual(said(t, room.id), ["pip: Pip: Porto.", "nova: Nova: Lisbon."]);
    assert.match(lastPrompt(t.models.nova), /Pip: Pip: Porto\./, "Nova heard Pip");
    assert.match(lastPrompt(t.models.nova), /asked you by name/);
    await t.gateway.sendRoomMessage(room.id, "Thanks @nova").done;
    const second = lastPrompt(t.models.nova);
    assert.ok(!second.includes("Porto"), "what it was told before isn't told again");
    assert.match(second, /User: Thanks @nova/);
  } finally {
    t.cleanup();
  }
});

test("rooms: hand_off queues the other bot with the message, at most 3 times per user message", async () => {
  const hand = (id: string, bot: string): Turn =>
    calls([{ id, name: "hand_off", input: { bot, message: "your turn" } }]);
  const t = setup({
    nova: [hand("n1", "Pip"), says("Nova done."), hand("n2", "Pip"), says("Nova done again.")],
    pip: [hand("p1", "zed"), says("Pip done.")],
    zed: [hand("z1", "nova"), says("Zed done.")],
  });
  try {
    const room = t.gateway.createRoom({ name: "Relay", botIds: ["nova", "pip", "zed"] });
    await t.gateway.sendRoomMessage(room.id, "Go").done;
    const lines = said(t, room.id);
    assert.deepEqual(
      lines.filter((l) => l.startsWith("(")),
      ["(Nova asked Pip to answer.)", "(Pip asked Zed to answer.)", "(Zed asked Nova to answer.)"],
    );
    assert.match(lastPrompt(t.models.pip), /Nova handed this to you: your turn/);
    const refused = t.models.nova.requests
      .flatMap((r) => r.messages)
      .find((m) => m.role === "tool" && m.toolCallId === "n2");
    assert.match(refused?.role === "tool" ? refused.output : "", /3 hand-offs already/);
    assert.equal(
      t.models.pip.requests.filter((r) => r.messages.at(-1)?.role === "user").length,
      1,
      "Pip answered once",
    );
  } finally {
    t.cleanup();
  }
});

test("rooms: a bot busy in its own chat is skipped with a notice; Stop ends the turn and the queue", async () => {
  const t = setup({ nova: [waits], pip: [waits] });
  try {
    const room = t.gateway.createRoom({ name: "Trip", botIds: ["nova", "pip"] });
    // Pip is working in its own chat.
    const own = await t.gateway.sendMessage("pip", "Work on this");
    const first = t.gateway.sendRoomMessage(room.id, "@Pip @Nova hello");
    await until(() => (t.gateway.listRooms()[0]?.working === "nova" ? true : undefined));
    assert.equal(t.gateway.listRooms()[0]?.running, true);
    assert.equal(
      t.gateway.activity().find((a) => a.botId === "nova")?.room,
      room.id,
      "the activity says where it answers",
    );
    assert.deepEqual(said(t, room.id), ["(Pip is busy elsewhere, so it didn't answer.)"]);
    assert.throws(() => t.gateway.sendRoomMessage(room.id, "again"), /still answering/);
    assert.throws(() => t.gateway.deleteRoom(room.id), /still answering/);
    assert.equal(t.gateway.interruptRoom(room.id), true);
    await first.done;
    assert.equal(t.gateway.listRooms()[0]?.working, null);
    assert.equal(t.gateway.interruptRoom(room.id), false);
    t.gateway.interrupt("pip");
    await own.done;
  } finally {
    t.cleanup();
  }
});

test("rooms: an approval card in a room is answered through the room, and a deleted bot leaves the room", async () => {
  const t = setup({
    nova: [calls([{ id: "c1", name: "write_file", input: { path: "a.txt", content: "hi" } }]), says("Written.")],
  });
  try {
    const room = t.gateway.createRoom({ name: "Work", botIds: ["nova", "pip"] });
    const run = t.gateway.sendRoomMessage(room.id, "@Nova write it");
    const card = await until(() =>
      chat(t, room.id).find((e) => e.body.kind === "approval" && e.body.state === "pending"),
    );
    assert.equal(card.speaker, "nova");
    assert.equal(t.gateway.answerApproval("nova", card.id, { allow: true }), false, "not Nova's own chat");
    assert.equal(t.gateway.answerApproval(roomLog(room.id), card.id, { allow: true }), true);
    await run.done;
    assert.deepEqual(said(t, room.id), ["nova: Written."]);
    await t.gateway.deleteBot("pip");
    assert.deepEqual(t.gateway.listRooms()[0]?.botIds, ["nova"]);
  } finally {
    t.cleanup();
  }
});

// ---------- HTTP

test("rooms http: create, message, read, a busy room, and delete with its chat", async () => {
  const t = setup({ nova: [waits] });
  const server = createHttpServer({
    gateway: t.gateway,
    bots: t.bots,
    store: t.store,
    providers: new Map(),
    credentials: new Credentials(new MemoryKeyStore(), {}),
    token: "secret",
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { authorization: "Bearer secret", "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, json: text ? (JSON.parse(text) as unknown) : undefined };
  };
  try {
    assert.equal((await call("POST", "/rooms", { name: "Solo", botIds: ["nova"] })).status, 400);
    assert.equal((await call("POST", "/rooms", { name: "X", botIds: "nova" })).status, 400);
    const made = await call("POST", "/rooms", { name: "Trip", botIds: ["nova", "pip"] });
    assert.equal(made.status, 201);
    const id = (made.json as { id: string }).id;
    assert.equal((await call("POST", `/rooms/${id}/messages`, { text: "@Nova hi" })).status, 202);
    await until(() => (t.gateway.listRooms()[0]?.working === "nova" ? true : undefined));
    assert.equal((await call("POST", `/rooms/${id}/messages`, { text: "again" })).status, 409);
    assert.equal((await call("DELETE", `/rooms/${id}`)).status, 409);
    const transcript = (await call("GET", `/rooms/${id}/transcript`)).json as TranscriptEntry[];
    assert.ok(transcript.some((e) => e.body.kind === "user_message"));
    assert.equal((await call("POST", `/rooms/${id}/interrupt`)).status, 202);
    await until(() => (t.gateway.listRooms()[0]?.working === null ? true : undefined));
    const renamed = await call("PATCH", `/rooms/${id}`, { name: "Holiday", leadId: "pip" });
    assert.deepEqual(
      [(renamed.json as { name: string }).name, (renamed.json as { leadId: string }).leadId],
      ["Holiday", "pip"],
    );
    assert.equal((await call("DELETE", `/rooms/${id}`)).status, 204);
    assert.equal(t.store.list(roomLog(id)).length, 0, "its chat went too");
    assert.equal((await call("GET", `/rooms/${id}/transcript`)).status, 404);
  } finally {
    server.closeAllConnections();
    server.close();
    t.cleanup();
  }
});

test("rooms: a mention of a bot outside the room still leaves the lead leading; a failed turn keeps what it missed", async () => {
  const t = setup({ pip: [fails("The API is down."), says("Back.")] });
  try {
    const room = t.gateway.createRoom({ name: "Trip", botIds: ["nova", "pip"], leadId: "pip" });
    await t.gateway.sendRoomMessage(room.id, "What would @Zed say?").done;
    assert.match(lastPrompt(t.models.pip), /You lead this group chat/);
    await t.gateway.sendRoomMessage(room.id, "Try again").done;
    assert.match(lastPrompt(t.models.pip), /What would @Zed say\?/, "the failed turn's message is told again");
  } finally {
    t.cleanup();
  }
});

test("rooms: a gateway that stopped mid-turn leaves no pending card or running step in a room's chat", () => {
  const t = setup({});
  try {
    const room = t.gateway.createRoom({ name: "Trip", botIds: ["nova", "pip"] });
    const log = roomLog(room.id);
    t.store.append(log, { kind: "run", provider: "openai", state: "running" }, { speaker: "nova" });
    t.store.append(
      log,
      { kind: "approval", tool: "shell", summary: "x", input: {}, state: "pending" },
      { speaker: "nova" },
    );
    const again = new Gateway(t.bots, t.store, new Map(), new LocalFolderComputers(t.dir));
    again.useRooms(t.rooms);
    const states = t.store.list(log).map((e) => ("state" in e.body ? e.body.state : undefined));
    assert.deepEqual(states, ["interrupted", "expired"]);
    const run = t.store.list(log)[0]?.body;
    assert.ok(run?.kind === "run" && !run.cutOff, "a room's run can't be resumed, so it isn't marked cut off");
  } finally {
    t.cleanup();
  }
});
