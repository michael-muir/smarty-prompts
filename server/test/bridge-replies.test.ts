// Bridge replies (#320): the mapping functions per app, splits, streamed edits with their pacing and fallbacks, and
// files both ways, ending with the real gateway and the fake provider. Offline.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BotRegistry } from "../src/bots.ts";
import { BridgeManager, type Replier } from "../src/bridges/manager.ts";
import {
  fromApp,
  linkedFiles,
  safeFileName,
  splitText,
  toDiscord,
  toMarkup,
  toSlack,
  toTelegramHtml,
} from "../src/bridges/markup.ts";
import { gatewaySink } from "../src/bridges/sink.ts";
import { BridgeStore } from "../src/bridges/store.ts";
import { type Clock, NO_REPLY, ReplyStream, replyText, WORKING } from "../src/bridges/stream.ts";
import { workspaceFileIn } from "../src/bridges/workspace.ts";
import { LocalFolderComputers } from "../src/computer.ts";
import { Gateway } from "../src/gateway.ts";
import { FakeProvider } from "../src/providers/fake.ts";
import type { ProviderRegistry } from "../src/providers/index.ts";
import { MemorySecretStore } from "../src/secrets.ts";
import { TranscriptStore } from "../src/transcript.ts";
import type { BridgeLimits, EntryBody, MessageRef, OutMessage, ProviderId, TranscriptEntry } from "../src/types.ts";
import { FAKE_TOKEN, FakeApp } from "./fakes/bridge.ts";

async function waitFor(check: () => boolean, what: string, ms = 3000): Promise<void> {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 2));
  }
}

// --- mapping ---

test("Markdown converts to each app's markup, leaving code alone", () => {
  const md = "# Plan\n**bold** and *it* ~~old~~ [docs](https://x.dev/a?b=1&c=2) `a<b` <tag>\n```js\nif (a < b) {}\n```";
  assert.equal(
    toTelegramHtml(md),
    '<b>Plan</b>\n<b>bold</b> and <i>it</i> <s>old</s> <a href="https://x.dev/a?b=1&amp;c=2">docs</a> <code>a&lt;b</code> &lt;tag&gt;\n<pre>if (a &lt; b) {}</pre>',
  );
  assert.equal(
    toSlack(md),
    "*Plan*\n*bold* and _it_ ~old~ <https://x.dev/a?b=1&amp;c=2|docs> `a<b` &lt;tag&gt;\n```if (a < b) {}```",
  );
  assert.equal(toDiscord(md), md);
  assert.equal(toMarkup("teams", md), md);
  assert.equal(toMarkup("telegram", "snake_case_name stays"), "snake_case_name stays");
});

test("what people write maps back to plain Markdown", () => {
  assert.equal(
    fromApp("slack", "see <https://a.dev|the docs> &amp; <https://b.dev> <@U1|ann>"),
    "see [the docs](https://a.dev) & https://b.dev @ann",
  );
  assert.equal(fromApp("teams", "<at>Nova</at> hi<br>there &lt;3"), "@Nova hi\nthere <3");
  assert.equal(fromApp("telegram", "*as is*"), "*as is*");
});

test("long replies split at the app's limit, at breaks, with code blocks closed and reopened", () => {
  const text = `${"word ".repeat(30)}\n\n${"line two ".repeat(10)}`;
  const pieces = splitText(text, 100);
  assert.ok(pieces.length > 1);
  assert.ok(pieces.every((p) => p.length <= 100));
  assert.equal(pieces.join(" ").replace(/\s+/g, " "), text.trim().replace(/\s+/g, " "));
  const code = splitText(`\`\`\`\n${"x = 1\n".repeat(40)}\`\`\``, 60);
  assert.ok(code.every((p) => p.length <= 60 && (p.match(/```/g)?.length ?? 0) % 2 === 0));
  assert.deepEqual(splitText("short", 100), ["short"]);
  assert.ok(
    splitText("a".repeat(250), 100).every((p) => p.length <= 100),
    "no break at all: a hard cut",
  );
});

test("a reply's links to workspace files are found; web links and escapes are not", () => {
  assert.deepEqual(
    linkedFiles(
      "See [report](out/report.pdf), ![chart](./chart%20one.png), [web](https://a.dev), [up](../x), `[c](c.txt)`",
    ),
    ["out/report.pdf", "chart one.png"],
  );
  assert.equal(safeFileName("../../etc/pass wd?.txt"), "pass wd_.txt");
  assert.equal(safeFileName(".."), "file");
});

test("workspace files are found only inside the workspace", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bridge-ws-"));
  try {
    writeFileSync(join(dir, "a.txt"), "hi");
    assert.deepEqual(await workspaceFileIn(dir, "a.txt"), { path: join(dir, "a.txt"), size: 2 });
    assert.equal(await workspaceFileIn(dir, "../a.txt"), undefined);
    assert.equal(await workspaceFileIn(dir, "missing.txt"), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- streaming ---

let seq = 0;
const entry = (id: string, body: EntryBody, runId = "run-1"): TranscriptEntry => ({
  seq: ++seq,
  updatedSeq: seq,
  id,
  botId: "nova",
  body,
  runId,
  createdAt: 0,
  updatedAt: 0,
});

/** Settles the promise chains a timer started; the fake replier never waits on real time. */
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
};

/** A clock that moves only when a test says so, so the pacing tests don't depend on the runner's speed (#342). */
class ManualClock implements Clock {
  private t = 1_000_000;
  private ids = 0;
  private timers: { id: number; at: number; fn: () => void }[] = [];
  now(): number {
    return this.t;
  }
  setTimeout(fn: () => void, ms: number): unknown {
    assert.ok(ms >= 0, `a timer of ${ms} ms`);
    const id = ++this.ids;
    this.timers.push({ id, at: this.t + ms, fn });
    return id;
  }
  clearTimeout(handle: unknown): void {
    this.timers = this.timers.filter((x) => x.id !== handle);
  }
  /** Moves time forward, firing each timer that falls due in order and letting its work settle. */
  async advance(ms: number): Promise<void> {
    const until = this.t + ms;
    await settle();
    for (;;) {
      const next = this.timers.filter((x) => x.at <= until).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!next) break;
      this.timers = this.timers.filter((x) => x !== next);
      this.t = next.at;
      next.fn();
      await settle();
    }
    this.t = until;
  }
}

/** Finishes a stream, moving the clock on while its final edit waits out the interval. */
async function finishOn(clock: ManualClock, stream: ReplyStream): Promise<void> {
  let done = false;
  const finished = stream.finish().then(() => {
    done = true;
  });
  for (let i = 0; i < 100 && !done; i++) await clock.advance(10);
  await finished;
}

function fakeReplier(limits: Partial<BridgeLimits> = {}) {
  const clock = new ManualClock();
  const posts: { at: number; op: "send" | "edit"; message: OutMessage }[] = [];
  const failEdits: unknown[] = [];
  let n = 0;
  const reply: Replier = {
    limits: { textLength: 100, editIntervalMs: 40, canEdit: true, fileBytes: 1000, ...limits },
    signal: new AbortController().signal,
    send: async (message): Promise<MessageRef> => {
      posts.push({ at: clock.now(), op: "send", message });
      return { chatId: "c", id: `m${++n}` };
    },
    edit: async (_ref, message) => {
      const fail = failEdits.shift();
      if (fail !== undefined) throw fail;
      posts.push({ at: clock.now(), op: "edit", message });
    },
  };
  return { reply, posts, failEdits, clock };
}

test("replyText joins the run's text, shows errors, and says when a tool is working", () => {
  const entries = [
    entry("a", { kind: "assistant_text", text: "Hello", streaming: false }),
    entry("s", { kind: "status", label: "Bash", tool: "Bash", state: "running" }),
    entry("b", { kind: "assistant_text", text: "other run", streaming: false }, "run-2"),
    entry("e", { kind: "error", message: "boom" }),
  ];
  assert.deepEqual(replyText(entries, "run-1"), { text: "Hello\n\nSomething went wrong: boom", working: true });
});

test("a streamed reply posts once, edits at most once per interval, and ends with a final edit", async () => {
  const { reply, posts, clock } = fakeReplier();
  const stream = new ReplyStream(reply, { minEditMs: 0, clock });
  stream.take(entry("u", { kind: "user_message", text: "hi" }));
  stream.start("run-1");
  let text = "";
  for (let i = 0; i < 12; i++) {
    text += `w${i} `;
    stream.take(entry("a", { kind: "assistant_text", text, streaming: true }));
    if (i === 3) stream.take(entry("s", { kind: "status", label: "Bash", tool: "Bash", state: "running" }));
    if (i === 6) stream.take(entry("s", { kind: "status", label: "Bash", tool: "Bash", state: "done" }));
    await clock.advance(10);
  }
  await finishOn(clock, stream);
  assert.equal(posts.filter((p) => p.op === "send").length, 1, "one message");
  const gaps = posts.slice(1).map((p, i) => p.at - (posts[i]?.at ?? 0));
  assert.ok(
    gaps.every((g) => g >= 40),
    `edits paced: ${gaps.join(",")}`,
  );
  assert.ok(
    posts.some((p) => p.message.text.includes(WORKING)),
    "a working line while the tool ran",
  );
  assert.equal(posts.at(-1)?.message.text, text.trim(), "the final edit is the whole reply, no working line");
});

test("a reply longer than the limit ends as several messages; an app that can't edit gets the final reply only", async () => {
  const long = `${"alpha ".repeat(15)}\n\n${"beta ".repeat(15)}`;
  const a = fakeReplier();
  const s1 = new ReplyStream(a.reply, { minEditMs: 0, clock: a.clock });
  s1.start("run-1");
  s1.take(entry("a", { kind: "assistant_text", text: long, streaming: false }));
  await a.clock.advance(60);
  await finishOn(a.clock, s1);
  assert.ok(a.posts.every((p) => p.message.text.length <= 100));
  assert.deepEqual(
    a.posts.map((p) => p.op),
    ["send", "edit", "send"],
  );

  const b = fakeReplier({ canEdit: false });
  const s2 = new ReplyStream(b.reply, { minEditMs: 0, clock: b.clock });
  s2.start("run-1");
  s2.take(entry("a", { kind: "assistant_text", text: "one", streaming: true }));
  await b.clock.advance(60);
  s2.take(entry("a", { kind: "assistant_text", text: "one two", streaming: false }));
  await finishOn(b.clock, s2);
  assert.deepEqual(
    b.posts.map((p) => [p.op, p.message.text]),
    [["send", "one two"]],
  );
});

test("when edits start failing the final reply is posted on its own; an empty run says so", async () => {
  const a = fakeReplier();
  a.failEdits.push(new Error("message can't be edited"));
  const s = new ReplyStream(a.reply, { minEditMs: 0, clock: a.clock });
  s.start("run-1");
  s.take(entry("a", { kind: "assistant_text", text: "one", streaming: true }));
  await a.clock.advance(20);
  s.take(entry("a", { kind: "assistant_text", text: "one two", streaming: true }));
  await a.clock.advance(80);
  s.take(entry("a", { kind: "assistant_text", text: "one two three", streaming: false }));
  await finishOn(a.clock, s);
  assert.deepEqual(
    a.posts.map((p) => [p.op, p.message.text]),
    [
      ["send", "one"],
      ["send", "one two three"],
    ],
  );
  const b = fakeReplier();
  const empty = new ReplyStream(b.reply, { minEditMs: 0, clock: b.clock });
  empty.start("run-1");
  await finishOn(b.clock, empty);
  assert.deepEqual(
    b.posts.map((p) => p.message.text),
    [NO_REPLY],
  );
});

test("files a reply links to are sent with it; one over the app's limit gets a note", async () => {
  const a = fakeReplier({ canEdit: false, fileBytes: 50 });
  const s = new ReplyStream(a.reply, {
    minEditMs: 0,
    workspaceFile: async (p) =>
      p === "big.bin" ? { path: "/w/big.bin", size: 51 } : p === "a.png" ? { path: "/w/a.png", size: 5 } : undefined,
  });
  s.start("run-1");
  s.take(
    entry("a", { kind: "assistant_text", text: "Here: ![a](a.png) [big](big.bin) [gone](gone.txt)", streaming: false }),
  );
  await s.finish();
  assert.equal(a.posts.length, 1);
  assert.deepEqual(a.posts[0]?.message.files, [{ name: "a.png", path: "/w/a.png" }]);
  assert.match(a.posts[0]?.message.text ?? "", /big\.bin is too big to send here/);
});

// --- end to end: the gateway and the fake provider ---

test("a bridged message runs as its sender, keeps the platform id, saves its files, and streams the answer back", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bridge-e2e-"));
  const bots = new BotRegistry(dir, [
    { id: "nova", name: "Nova", provider: "fake", avatar: { shape: "circle", color: "amber" } },
  ]);
  const transcript = new TranscriptStore(dir);
  const providers: ProviderRegistry = new Map<ProviderId, FakeProvider>([["fake", new FakeProvider(15)]]);
  const computers = new LocalFolderComputers(dir);
  const gateway = new Gateway(bots, transcript, providers, computers);
  const app = new FakeApp();
  app.limits = { textLength: 200, editIntervalMs: 20, canEdit: true, fileBytes: 10 };
  app.files = new Map([
    ["f1", new TextEncoder().encode("notes")],
    ["f2", new TextEncoder().encode("far too big")],
  ]);
  const store = new BridgeStore(dir, new MemorySecretStore());
  const manager = new BridgeManager({
    store,
    factories: [app.factory("telegram")],
    sink: gatewaySink({
      bots: () => bots.list(),
      seesBot: () => true,
      sendMessage: (botId, text, threadId, authorId, extra) =>
        gateway
          .sendMessage(botId, text, undefined, threadId, [], authorId, extra)
          .then(({ entry: e, done }) => ({ runId: e.runId ?? "", done })),
      subscribe: (botId, l) => transcript.subscribe(botId, l),
      minEditMs: 0,
    }),
    backoff: { minMs: 5, maxMs: 40, random: () => 0 },
  });
  try {
    const opened = app.nextConnection();
    const bridge = await manager.add(
      { kind: "telegram", name: "T", secrets: { botToken: FAKE_TOKEN }, allow: ["u-ann"] },
      "acct-owner",
      new AbortController().signal,
    );
    store.link(bridge.id, { chatId: "c1", botId: "nova" });
    store.claim(bridge.id, "u-ann", "acct-ann");
    const conn = await opened;
    conn.emit({ kind: "ready" });
    conn.emit({
      kind: "message",
      id: "1",
      chatId: "c1",
      userId: "u-ann",
      userName: "Ann",
      text: "hello there",
      files: [
        { id: "f1", name: "notes.txt", size: 5 },
        { id: "f2", name: "big.txt", size: 11 },
      ],
      at: 0,
    });
    const final = "Nova here. You said: hello there\n\nAttached: inbox/notes.txt";
    await waitFor(() => (app.edits.at(-1)?.message.text ?? app.sent.at(-1)?.message.text) === final, "the final reply");
    assert.match(app.sent[0]?.message.text ?? "", /big\.txt is too big/);
    assert.equal(app.sent.length, 2, "the refusal and one streamed message");
    assert.ok(app.edits.length >= 1, "edited as it streamed");
    const user = transcript.list("nova").find((e) => e.body.kind === "user_message");
    assert.ok(user && user.body.kind === "user_message");
    assert.equal(user.body.authorId, "acct-ann");
    assert.deepEqual(user.body.via, {
      bridgeId: bridge.id,
      kind: "telegram",
      userId: "u-ann",
      userName: "Ann",
      chatId: "c1",
    });
    const saved = join(computers.folderOf("nova"), "inbox", "notes.txt");
    assert.ok(existsSync(saved));
    assert.equal(readFileSync(saved, "utf8"), "notes");
  } finally {
    await manager.stopAll();
    await gateway.shutdown();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
