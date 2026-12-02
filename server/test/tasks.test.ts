// Tasks and to-dos (#259): the store, the bot tools, the gateway's wiring, the routes and the change stream.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BotRegistry } from "../src/bots.ts";
import { LocalFolderComputers } from "../src/computer.ts";
import { Gateway } from "../src/gateway.ts";
import { createHttpServer } from "../src/http.ts";
import { Credentials, MemoryKeyStore } from "../src/keys.ts";
import type { ProviderRegistry } from "../src/providers/index.ts";
import { TaskError, TaskStore } from "../src/tasks/store.ts";
import { defaultTools, taskAddTool, taskDoneTool, taskUpdateTool } from "../src/tools/index.ts";
import { TranscriptStore } from "../src/transcript.ts";
import type { AgentProvider, BotTask, RunCallbacks, RunOutcome, RunRequest, TaskChanged } from "../src/types.ts";

const tempDir = () => mkdtempSync(join(tmpdir(), "smarty-tasks-"));
const clean = (dir: string) => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });

test("task store: adds, changes and lists per bot, open first; kept on disk; listeners hear each change", () => {
  const dir = tempDir();
  try {
    let now = 1000;
    const store = new TaskStore(dir, () => now);
    const heard: TaskChanged[] = [];
    const stop = store.subscribe((c) => heard.push(c));
    const a = store.add("nova", { title: "  Write   the report " });
    assert.equal(a.title, "Write the report");
    assert.equal(a.kind, "task");
    assert.equal(a.state, "open");
    now = 2000;
    const b = store.add("nova", { title: "Buy milk", kind: "todo", note: "2 litres" });
    now = 3000;
    store.update("nova", a.id, { state: "done" });
    assert.deepEqual(
      store.list("nova").map((t) => [t.title, t.state]),
      [
        ["Buy milk", "open"],
        ["Write the report", "done"],
      ],
    );
    assert.equal(new TaskStore(dir).get("nova", b.id)?.note, "2 litres", "kept on disk");
    assert.deepEqual(store.list("pixel"), [], "each bot has its own");
    store.update("nova", b.id, { note: "" });
    assert.equal(store.get("nova", b.id)?.note, undefined, "an empty note clears it");
    assert.ok(store.remove("nova", b.id));
    assert.deepEqual(
      heard.map((h) => [h.botId, h.task.title, h.removed ?? false]),
      [
        ["nova", "Write the report", false],
        ["nova", "Buy milk", false],
        ["nova", "Write the report", false],
        ["nova", "Buy milk", false],
        ["nova", "Buy milk", true],
      ],
    );
    stop();
    store.add("nova", { title: "Quiet" });
    assert.equal(heard.length, 5, "unsubscribed");
    store.removeBot("nova");
    assert.deepEqual(store.list("nova"), []);
  } finally {
    clean(dir);
  }
});

test("task store: bad input is refused in words", () => {
  const dir = tempDir();
  try {
    const store = new TaskStore(dir);
    assert.throws(() => store.add("nova", { title: " " }), /title/);
    assert.throws(() => store.add("nova", { title: "x".repeat(201) }), /200/);
    assert.throws(() => store.add("nova", { title: "x", kind: "chore" as "task" }), /kind/);
    assert.throws(() => store.add("nova", { title: "x", note: "n".repeat(2001) }), /2000/);
    const t = store.add("nova", { title: "x" });
    assert.throws(() => store.update("nova", t.id, { state: "later" as "open" }), /state/);
    assert.throws(() => store.update("nova", "nope", { state: "done" }), TaskError);
    assert.throws(() => store.list("../x"), TaskError);
  } finally {
    clean(dir);
  }
});

test("task tools: add, update and finish by id or title; refusals are results; no approval", async () => {
  const dir = tempDir();
  try {
    const store = new TaskStore(dir);
    const ctx = { workspaceDir: dir, signal: new AbortController().signal, tasks: store.access("nova") };
    for (const tool of [taskAddTool, taskUpdateTool, taskDoneTool]) {
      assert.equal(tool.approval, "none");
      assert.equal(tool.available?.({}), false, "only offered with tasks");
      assert.equal(tool.available?.({ tasks: true }), true);
      assert.ok(defaultTools().includes(tool));
    }
    const added = await taskAddTool.run({ title: "Draft", kind: "todo" }, ctx);
    assert.ok(added.ok);
    const [t] = store.list("nova");
    assert.ok(t);
    assert.match(added.output, new RegExp(t.id));
    const changed = await taskUpdateTool.run({ task: "draft", note: "first pass", title: "Draft v1" }, ctx);
    assert.ok(changed.ok, changed.output);
    assert.equal(store.get("nova", t.id)?.note, "first pass");
    const done = await taskDoneTool.run({ task: t.id }, ctx);
    assert.ok(done.ok);
    assert.equal(store.get("nova", t.id)?.state, "done");
    assert.equal((await taskDoneTool.run({ task: "nope" }, ctx)).ok, false);
    assert.equal((await taskUpdateTool.run({ task: t.id, state: "later" }, ctx)).ok, false);
    assert.equal((await taskAddTool.run({ title: "x" }, { workspaceDir: dir, signal: ctx.signal })).ok, false);
  } finally {
    clean(dir);
  }
});

class RecordingProvider implements AgentProvider {
  readonly id = "fake" as const;
  readonly requests: RunRequest[] = [];
  async run(req: RunRequest, cb: RunCallbacks): Promise<RunOutcome> {
    this.requests.push(req);
    cb.emit({ type: "text", blockId: "t", text: "Done." });
    return { status: "finished" };
  }
}

/** Reads SSE events from a stream until `want` of the named event arrived. */
async function readEvents(res: Response, name: string, want: number): Promise<unknown[]> {
  const body = res.body;
  assert.ok(body);
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const out: unknown[] = [];
  let buf = "";
  while (out.length < want) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let end = buf.indexOf("\n\n");
    while (end >= 0) {
      const block = buf.slice(0, end);
      buf = buf.slice(end + 2);
      const lines = block.split("\n");
      const data = lines.find((l) => l.startsWith("data: "));
      if (lines.includes(`event: ${name}`) && data) out.push(JSON.parse(data.slice(6)));
      end = buf.indexOf("\n\n");
    }
  }
  await reader.cancel();
  return out;
}

test("task routes: list, mark done, remove; task-changed reaches every client; a run carries its tasks", async () => {
  const dir = tempDir();
  const bots = new BotRegistry(dir, [
    { id: "nova", name: "Nova", provider: "fake", avatar: { shape: "star", color: "blue" } },
  ]);
  const store = new TranscriptStore(dir);
  const provider = new RecordingProvider();
  const providers: ProviderRegistry = new Map([["fake", provider]]);
  const gateway = new Gateway(bots, store, providers, new LocalFolderComputers(dir));
  const tasks = new TaskStore(dir);
  gateway.useTasks(tasks);
  const server = createHttpServer({
    gateway,
    bots,
    store,
    providers,
    credentials: new Credentials(new MemoryKeyStore(), {}),
    tasks,
    token: "secret",
    heartbeatMs: 50,
  });
  const headers = { authorization: "Bearer secret", "content-type": "application/json" };
  try {
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
    await gateway.sendMessage("nova", "hi").then((s) => s.done);
    assert.ok(provider.requests[0]?.tasks, "a run carries its bot's tasks");

    const one = await fetch(`${base}/tasks/events`, { headers });
    const two = await fetch(`${base}/tasks/events`, { headers });
    const heard = Promise.all([readEvents(one, "task-changed", 2), readEvents(two, "task-changed", 2)]);
    const t = tasks.add("nova", { title: "Ship it" });
    const done = await fetch(`${base}/bots/nova/tasks/${t.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ state: "done" }),
    });
    assert.equal(((await done.json()) as BotTask).state, "done");
    for (const events of await heard) {
      assert.deepEqual(
        (events as TaskChanged[]).map((e) => [e.botId, e.task.state]),
        [
          ["nova", "open"],
          ["nova", "done"],
        ],
      );
    }

    const bad = await fetch(`${base}/bots/nova/tasks/${t.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ state: "maybe" }),
    });
    assert.equal(bad.status, 400);
    const list = (await (await fetch(`${base}/bots/nova/tasks`, { headers })).json()) as BotTask[];
    assert.deepEqual(
      list.map((x) => x.id),
      [t.id],
    );
    assert.equal((await fetch(`${base}/bots/nova/tasks/nope`, { method: "DELETE", headers })).status, 404);
    assert.equal((await fetch(`${base}/bots/nova/tasks/${t.id}`, { method: "DELETE", headers })).status, 204);
    assert.deepEqual(tasks.list("nova"), []);
    assert.equal((await fetch(`${base}/tasks/events`)).status, 401, "the stream needs access to this gateway");
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    clean(dir);
  }
});
