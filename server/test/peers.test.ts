// Bots checking on, reading and messaging each other (#131): the text the tools give back, and the gateway's side.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BotRegistry } from "../src/bots.ts";
import { LocalFolderComputers } from "../src/computer.ts";
import { Gateway, MAX_HOPS, peerPrompt } from "../src/gateway.ts";
import { HOSTED_TOOLS, offeredTools } from "../src/hosted-tools.ts";
import { ago, chatText, findBot, replyText, stateFromTranscript, statusList } from "../src/peers/text.ts";
import { PEER_TOOLS } from "../src/peers/tools.ts";
import type { ProviderRegistry } from "../src/providers/index.ts";
import { TranscriptStore } from "../src/transcript.ts";
import type {
  AgentProvider,
  Bot,
  EntryBody,
  RunCallbacks,
  RunOutcome,
  RunRequest,
  TranscriptEntry,
} from "../src/types.ts";

const bot = (id: string, name: string, extra: Partial<Bot> = {}): Bot => ({
  id,
  name,
  provider: "fake",
  avatar: { shape: "star", color: "violet" },
  ...extra,
});

let seq = 0;
const entry = (body: EntryBody, extra: Partial<TranscriptEntry> = {}): TranscriptEntry => {
  seq += 1;
  return { seq, updatedSeq: seq, id: `e${seq}`, botId: "starry", body, createdAt: seq, updatedAt: seq, ...extra };
};

// ---------- The text

test("peers: a bot is found by id or name, ignoring case and a leading @", () => {
  const bots = [bot("nova", "Nova"), bot("starry-2", "Starry")];
  assert.equal(findBot(bots, "starry-2")?.name, "Starry");
  assert.equal(findBot(bots, " @starry ")?.id, "starry-2");
  assert.equal(findBot(bots, "NOVA")?.id, "nova");
  assert.equal(findBot(bots, "pixel"), undefined);
  assert.equal(findBot(bots, "  "), undefined);
});

test("peers: the status list marks the caller and the main bot, and says what each is doing", () => {
  const bots = [bot("nova", "Nova"), bot("starry", "Starry", { provider: "claude", model: "claude-sonnet-4-5" })];
  const now = 10 * 60_000;
  const text = statusList(
    bots,
    "nova",
    "nova",
    (b) =>
      b.id === "starry"
        ? { running: true, workingOn: "Write the\nweekly report", lastActive: now - 3 * 60_000 }
        : { running: false, lastRun: "failed" },
    now,
  );
  assert.equal(
    text,
    [
      "The user's bots (2):",
      '- Nova (id "nova"; fake; you, the main bot): idle; its last task failed',
      '- Starry (id "starry"; claude, claude-sonnet-4-5): working on: "Write the weekly report"; last active 3 min ago',
    ].join("\n"),
  );
});

test("peers: a bot's state comes from its transcript: its latest run and the message that started it", () => {
  const entries = [
    entry({ kind: "user_message", text: "old" }, { runId: "r1" }),
    entry({ kind: "run", provider: "fake", state: "finished" }, { id: "r1", runId: "r1" }),
    entry({ kind: "user_message", text: "Write the report" }, { runId: "r2" }),
    entry({ kind: "run", provider: "fake", state: "running" }, { id: "r2", runId: "r2" }),
  ];
  const last = entries.at(-1)?.updatedAt;
  assert.deepEqual(stateFromTranscript(entries, true), {
    running: true,
    workingOn: "Write the report",
    lastActive: last,
  });
  assert.deepEqual(stateFromTranscript(entries.slice(0, 2), false), {
    running: false,
    lastRun: "finished",
    lastActive: entries[1]?.updatedAt,
  });
  assert.deepEqual(stateFromTranscript([], false), { running: false });
});

test("peers: a chat reads as lines, newest turns kept, card answers and threads left out", () => {
  const entries = [
    entry({ kind: "user_message", text: "first" }),
    entry({ kind: "assistant_text", text: "one", streaming: false }),
    entry({
      kind: "user_message",
      text: "Fix the build",
      from: { botId: "nova", name: "Nova", avatar: bot("n", "N").avatar },
    }),
    entry({ kind: "status", label: "Running npm test", tool: "Bash", state: "failed" }),
    entry({ kind: "approval", tool: "Bash", summary: "Running rm -rf dist", input: {}, state: "approved" }),
    entry({
      kind: "card",
      card: { kind: "secret", name: "GITHUB_TOKEN", label: "Token" },
      state: "answered",
      answer: { kind: "secret", saved: true },
    }),
    entry({ kind: "choice", prompt: "Which?", options: [], allowCustom: true, state: "answered", answer: "B" }),
    entry({ kind: "assistant_text", text: "in a thread", streaming: false }, { threadId: "e1" }),
    entry({ kind: "assistant_text", text: "rolled back", streaming: false }, { hidden: true }),
    entry({ kind: "error", message: "Out of credits" }),
    entry({ kind: "run", provider: "fake", state: "running" }),
  ];
  assert.equal(
    chatText("Starry", entries, 1),
    [
      "Starry's chat, its latest turn (earlier messages not shown):",
      "",
      "From Nova (a bot): Fix the build",
      "[step: Running npm test (failed)]",
      "[asked the user to approve: Running rm -rf dist (approved)]",
      "[asked the user for the secret GITHUB_TOKEN (answered)]",
      '[asked the user: Which? (answered "B")]',
      "[error: Out of credits]",
      "(still working)",
    ].join("\n"),
  );
  assert.match(chatText("Starry", entries, 5), /^Starry's chat, its latest 2 turns:\n\nUser: first\nStarry: one\n/);
  assert.equal(chatText("Starry", [], 5), "Starry's chat is empty.");
});

test("peers: a long chat keeps its newest text, and a reply is the run's text and errors", () => {
  const long = Array.from({ length: 30 }, (_, i) =>
    entry({ kind: "assistant_text", text: `${i} ${"x".repeat(1500)}`, streaming: false }),
  );
  const text = chatText("Starry", [entry({ kind: "user_message", text: "go" }), ...long], 5);
  assert.match(text, /^Starry's chat, its latest turn \(earlier messages not shown\):/);
  assert.match(text, /Starry: 29 x+$/);
  assert.ok(text.length < 13_000);

  const run = [
    entry({ kind: "assistant_text", text: "Half done.", streaming: false }, { runId: "r" }),
    entry({ kind: "assistant_text", text: "other run", streaming: false }, { runId: "q" }),
    entry({ kind: "error", message: "It broke." }, { runId: "r" }),
  ];
  assert.equal(replyText(run, "r"), "Half done.\n[error: It broke.]");
  assert.equal(replyText(run, "none"), "(It didn't write a reply.)");
});

test("peers: how long ago reads short", () => {
  const now = 1_000_000_000;
  assert.equal(ago(now - 10_000, now), "just now");
  assert.equal(ago(now - 5 * 60_000, now), "5 min ago");
  assert.equal(ago(now - 3 * 3_600_000, now), "3 h ago");
  assert.equal(ago(now - 26 * 3_600_000, now), "1 day ago");
  assert.equal(ago(now - 50 * 3_600_000, now), "2 days ago");
});

// ---------- The tools

test("peers: the bot tools are offered with peers, the computer tools with a computer", () => {
  const peers = { list: () => "", read: () => ({ ok: true, text: "" }), message: async () => ({ ok: true, text: "" }) };
  assert.deepEqual(
    offeredTools({ peers }).map((d) => d.name),
    ["list_bots", "read_bot_chat", "message_bot"],
  );
  assert.deepEqual(offeredTools({}), []);
  assert.equal(HOSTED_TOOLS.length, 12, "the computer, bot and routine tools");
});

test("peers: the tools check their inputs before asking the gateway", async () => {
  const asked: unknown[] = [];
  const peers = {
    list: () => "list",
    read: (b: string, t: number) => (asked.push(["read", b, t]), { ok: true, text: "chat" }),
    message: async (b: string, m: string, o: { wait: boolean }) => (
      asked.push(["message", b, m, o.wait]), { ok: true, text: "sent" }
    ),
  };
  const access = { peers, requestApproval: async () => ({ allow: true as const }) };
  const signal = new AbortController().signal;
  const [list, read, message] = PEER_TOOLS;
  assert.ok(list && read && message);
  assert.deepEqual(await list.call({}, access, signal), { ok: true, text: "list" });
  assert.deepEqual(await read.call({ bot: "Starry" }, access, signal), { ok: true, text: "chat" });
  assert.equal((await read.call({ bot: "Starry", turns: 50 }, access, signal)).ok, false);
  assert.equal((await read.call({}, access, signal)).ok, false);
  assert.deepEqual(await message.call({ bot: "Starry", message: "hi", wait: false }, access, signal), {
    ok: true,
    text: "sent",
  });
  assert.equal((await message.call({ bot: "Starry", message: " " }, access, signal)).ok, false);
  assert.equal((await message.call({ bot: "Starry", message: "hi", wait: "no" }, access, signal)).ok, false);
  assert.deepEqual(asked, [
    ["read", "Starry", 5],
    ["message", "Starry", "hi", false],
  ]);
  assert.equal((await list.call({}, { requestApproval: access.requestApproval }, signal)).ok, false, "no peers");
  assert.equal(read.summary({ bot: "Starry" }), "Reading Starry's chat");
});

// ---------- Through the gateway

type Script = (req: RunRequest, cb: RunCallbacks) => Promise<RunOutcome>;

/** Each bot's run does what its script says; a bot without one just replies. */
class ScriptedProvider implements AgentProvider {
  readonly id = "fake" as const;
  readonly scripts = new Map<string, Script>();
  readonly prompts = new Map<string, string[]>();
  async run(req: RunRequest, cb: RunCallbacks): Promise<RunOutcome> {
    this.prompts.set(req.botId, [...(this.prompts.get(req.botId) ?? []), req.prompt]);
    const script = this.scripts.get(req.botId);
    if (script) return script(req, cb);
    cb.emit({ type: "text", blockId: "t", text: `${req.botName} says hi` });
    return { status: "finished" };
  }
}

function setup(names = ["Nova", "Starry"]) {
  const dir = mkdtempSync(join(tmpdir(), "smarty-peers-"));
  const bots = new BotRegistry(
    dir,
    names.map((n) => bot(n.toLowerCase(), n)),
  );
  const store = new TranscriptStore(dir);
  const provider = new ScriptedProvider();
  const providers: ProviderRegistry = new Map([["fake", provider]]);
  const gateway = new Gateway(bots, store, providers, new LocalFolderComputers(dir));
  return {
    dir,
    store,
    gateway,
    provider,
    cleanup: () => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
  };
}

const peersOf = (req: RunRequest) => {
  assert.ok(req.peers, "every run can reach the other bots");
  return req.peers;
};

test("peers: a bot messages another, which answers in its own chat, and gets the reply back", async () => {
  const t = setup();
  try {
    let got: { ok: boolean; text: string } | undefined;
    t.provider.scripts.set("nova", async (req) => {
      got = await peersOf(req).message("Starry", "How's the report?", { wait: true, signal: req.signal });
      return { status: "finished" };
    });
    t.provider.scripts.set("starry", async (_req, cb) => {
      cb.emit({ type: "text", blockId: "a", text: "Nearly done: two charts left." });
      return { status: "finished" };
    });
    const { done } = await t.gateway.sendMessage("nova", "Ask Starry how the report is going");
    await done;
    assert.deepEqual(got, { ok: true, text: "Starry replied:\n\nNearly done: two charts left." });
    assert.deepEqual(t.provider.prompts.get("starry"), [peerPrompt("Nova", "How's the report?")]);
    const asked = t.store.list("starry").find((e) => e.body.kind === "user_message");
    assert.deepEqual(asked?.body, {
      kind: "user_message",
      text: "How's the report?",
      from: { botId: "nova", name: "Nova", avatar: { shape: "star", color: "violet" } },
    });
    assert.equal(t.gateway.isRunning("starry"), false);
  } finally {
    t.cleanup();
  }
});

test("peers: list and read through the gateway see the other bot's chat", async () => {
  const t = setup();
  try {
    await (await t.gateway.sendMessage("starry", "Write the report")).done;
    let list = "";
    let read: { ok: boolean; text: string } | undefined;
    let unknown: { ok: boolean; text: string } | undefined;
    t.provider.scripts.set("nova", async (req) => {
      list = peersOf(req).list();
      read = peersOf(req).read("starry", 5);
      unknown = peersOf(req).read("Pixel", 5);
      return { status: "finished" };
    });
    await (await t.gateway.sendMessage("nova", "What is Starry doing?")).done;
    assert.match(list, /- Nova \(id "nova"; fake; you, the main bot\)/);
    assert.match(list, /- Starry \(id "starry"; fake\): idle; its last task finished; last active just now/);
    assert.equal(read?.ok, true);
    assert.match(read?.text ?? "", /User: Write the report\nStarry: Starry says hi/);
    assert.deepEqual(unknown, { ok: false, text: `There's no bot called "Pixel". The user's bots: Nova, Starry.` });
  } finally {
    t.cleanup();
  }
});

test("peers: a bot can't message itself, nor a busy bot, and a message without waiting returns at once", async () => {
  const t = setup();
  try {
    let release = () => {};
    const busy = new Promise<void>((r) => {
      release = r;
    });
    t.provider.scripts.set("starry", async () => {
      await busy;
      return { status: "finished" };
    });
    const results: { ok: boolean; text: string }[] = [];
    t.provider.scripts.set("nova", async (req) => {
      const p = peersOf(req);
      results.push(await p.message("nova", "hi me", { wait: true, signal: req.signal }));
      results.push(await p.message("starry", "start", { wait: false, signal: req.signal }));
      results.push(await p.message("starry", "again", { wait: true, signal: req.signal }));
      return { status: "finished" };
    });
    await (await t.gateway.sendMessage("nova", "go")).done;
    assert.deepEqual(results, [
      { ok: false, text: "You can't message yourself." },
      { ok: true, text: "Sent. Starry is working on it; read its chat later for the reply." },
      { ok: false, text: "Starry is busy right now; check later or read its chat." },
    ]);
    assert.equal(t.gateway.isRunning("starry"), true);
    release();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(t.gateway.isRunning("starry"), false);
  } finally {
    t.cleanup();
  }
});

test(`peers: a chain of bot messages stops after ${MAX_HOPS} hops`, async () => {
  const names = ["A", "B", "C", "D", "E"];
  const t = setup(names);
  try {
    const results = new Map<string, { ok: boolean; text: string }>();
    for (const [i, name] of names.entries()) {
      const next = names[i + 1];
      if (!next) continue;
      t.provider.scripts.set(name.toLowerCase(), async (req) => {
        const r = await peersOf(req).message(next, "pass it on", { wait: true, signal: req.signal });
        results.set(name, r);
        return { status: "finished" };
      });
    }
    await (await t.gateway.sendMessage("a", "start the chain")).done;
    assert.equal(results.get("A")?.ok, true);
    assert.equal(results.get("C")?.ok, true);
    assert.deepEqual(results.get("D"), {
      ok: false,
      text: `You were messaged by a chain of ${MAX_HOPS} bots, so you can't message another. Tell the user instead.`,
    });
    assert.equal(t.store.list("e").length, 0, "E never got a message");
  } finally {
    t.cleanup();
  }
});

test("peers: stopping the sender stops its wait, not the receiver's run", async () => {
  const t = setup();
  try {
    let release = () => {};
    const slow = new Promise<void>((r) => {
      release = r;
    });
    let got: { ok: boolean; text: string } | undefined;
    t.provider.scripts.set("starry", async (_req, cb) => {
      await slow;
      cb.emit({ type: "text", blockId: "a", text: "Done anyway." });
      return { status: "finished" };
    });
    t.provider.scripts.set("nova", async (req) => {
      got = await peersOf(req).message("starry", "Take your time", { wait: true, signal: req.signal });
      return { status: req.signal.aborted ? "interrupted" : "finished" };
    });
    const { done } = await t.gateway.sendMessage("nova", "go");
    while (!t.gateway.isRunning("starry")) await new Promise((r) => setTimeout(r, 5));
    t.gateway.interrupt("nova");
    await done;
    assert.deepEqual(got, { ok: false, text: "Your run was stopped before the reply came." });
    assert.equal(t.gateway.isRunning("starry"), true);
    release();
    while (t.gateway.isRunning("starry")) await new Promise((r) => setTimeout(r, 5));
    assert.match(
      t.store
        .list("starry")
        .map((e) => (e.body.kind === "assistant_text" ? e.body.text : ""))
        .join(""),
      /Done anyway/,
    );
  } finally {
    t.cleanup();
  }
});

test("peers: a busy bot with no message of its own (a resumed run) reads as carrying on", () => {
  const text = statusList([bot("nova", "Nova")], "x", undefined, () => ({ running: true }), 0);
  assert.match(text, /Nova \(id "nova"; fake\): working \(carrying on with its last task\)$/);
});

test("peers: a message from another bot can't be rolled back to", async () => {
  const t = setup();
  try {
    t.provider.scripts.set("nova", async (req) => {
      await peersOf(req).message("starry", "hello", { wait: true, signal: req.signal });
      return { status: "finished" };
    });
    await (await t.gateway.sendMessage("nova", "say hi to Starry")).done;
    const fromNova = t.store.list("starry").find((e) => e.body.kind === "user_message");
    assert.ok(fromNova);
    assert.throws(() => t.gateway.rollBack("starry", fromNova.id), /Only a message you sent/);
  } finally {
    t.cleanup();
  }
});
