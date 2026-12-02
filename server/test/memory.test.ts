// Tests for bot memory (#256): the store, ranking and context budget, the tools, refusing secrets, and the routes.
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runInstructions, runShape, systemPrompt } from "../src/agent/loop.ts";
import { memoryRoute } from "../src/memory/routes.ts";
import { contextBlock, MemoryStore, memoryProblem } from "../src/memory/store.ts";
import { defaultTools, forgetTool, recallTool, rememberTool } from "../src/tools/index.ts";
import { type Memory, type RunRequest, SHARED_MEMORY } from "../src/types.ts";

function withStore(fn: (store: MemoryStore, dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "smarty-memory-"));
  try {
    fn(new MemoryStore(dir), dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const noSecrets = () => ({});

test("keeps each bot's memories apart and shares one", () => {
  withStore((store, dir) => {
    const a = store.add("alpha", "Alpha likes tea");
    store.add("beta", "Beta likes coffee");
    assert.deepEqual(
      store.visibleTo("alpha").map((m) => m.text),
      ["Alpha likes tea"],
    );
    store.update(a.id, { shared: true });
    assert.equal(store.get(a.id)?.botId, SHARED_MEMORY);
    assert.deepEqual(
      store
        .visibleTo("beta")
        .map((m) => m.text)
        .sort(),
      ["Alpha likes tea", "Beta likes coffee"],
    );
    // Survives a restart, and skips a line that doesn't parse.
    appendFileSync(join(dir, "memory", "beta.jsonl"), "not json\n");
    const again = new MemoryStore(dir);
    assert.equal(again.visibleTo("beta").length, 2);
    again.removeBot("beta");
    assert.deepEqual(
      again.all().map((m) => m.text),
      ["Alpha likes tea"],
    );
  });
});

const mem = (id: string, text: string, updatedAt: number): Memory => ({
  id,
  botId: "b",
  text,
  createdAt: updatedAt,
  updatedAt,
});

test("the context block ranks and stays in its budget", () => {
  const list = [
    mem("1", "The user's dog is called Rex", 1),
    mem("2", "Deploys go out on Fridays", 3),
    mem("3", "The user prefers short answers", 2),
  ];
  const block = contextBlock(list, "what is my dog called?");
  const lines = block.split("\n").slice(1);
  assert.match(lines[0] ?? "", /Rex/);
  assert.match(lines[1] ?? "", /Fridays/, "then the newest");
  assert.ok(contextBlock(list, "dog", 60).length < 200);
  assert.equal(contextBlock(list, "dog", 60).split("\n").length, 2, "only what fits");
  assert.equal(contextBlock([], "anything"), "");
});

test("remember refuses secrets", () => {
  assert.equal(memoryProblem("The user likes tea"), undefined);
  assert.ok(memoryProblem("my key is sk-abcdefghijklmnopqrstuv"));
  assert.ok(memoryProblem("token ghp_abcdefghijklmnopqrstuvwxyz0123"));
  assert.ok(memoryProblem("the password is hunter2-horse", { PASS: "hunter2-horse" }));
  assert.ok(memoryProblem("   "));
  withStore((store) => {
    const access = store.access("b", "run-1", () => ({ PASS: "correct-horse-battery" }));
    assert.ok(access);
    assert.throws(() => access.remember("pw correct-horse-battery", false), /password or key/);
    assert.equal(store.all().length, 0);
  });
});

test("the tools remember, recall and forget", async () => {
  const dir = mkdtempSync(join(tmpdir(), "smarty-memory-"));
  try {
    const store = new MemoryStore(dir);
    const memory = store.access("b", "run-1", noSecrets);
    assert.ok(memory);
    const ctx = { workspaceDir: dir, signal: new AbortController().signal, memory };
    const saved = await rememberTool.run({ text: "The user's name is Sam" }, ctx);
    assert.equal(saved.ok, true);
    const id = store.all()[0]?.id ?? "";
    assert.equal(store.all()[0]?.source, "run-1");
    const found = await recallTool.run({ query: "name" }, ctx);
    assert.match(found.output, /Sam/);
    const refused = await rememberTool.run({ text: "sk-abcdefghijklmnopqrstuvwxyz" }, ctx);
    assert.equal(refused.ok, false);
    assert.equal((await forgetTool.run({ id: "nope" }, ctx)).ok, false);
    assert.equal((await forgetTool.run({ id }, ctx)).ok, true);
    assert.equal(store.all().length, 0);
    // Another bot can't forget this bot's memories.
    const other = store.add("c", "C's own");
    assert.equal(memory.forget(other.id), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the loop's system prompt carries the memory block; memory off means no tools and no block", () => {
  withStore((store) => {
    store.add("b", "The user's dog is called Rex");
    const memory = store.access("b", "run", noSecrets);
    assert.ok(memory);
    const req = {
      botId: "b",
      botName: "B",
      prompt: "walk the dog",
      workspaceDir: ".",
      instructions: "Be kind.",
      memory,
      signal: new AbortController().signal,
    } satisfies RunRequest;
    const shape = runShape(req);
    const offered = defaultTools().filter((t) => t.available?.(shape) ?? true);
    assert.ok(offered.some((t) => t.spec.name === "remember"));
    assert.match(systemPrompt(runInstructions(req), offered, shape), /Be kind\.[\s\S]*Rex/);

    store.setEnabled("b", false);
    assert.equal(store.access("b", "run", noSecrets), undefined);
    const off = { ...req, memory: undefined };
    assert.ok(!defaultTools().some((t) => t.spec.name === "recall" && (t.available?.(runShape(off)) ?? true)));
    assert.equal(runInstructions(off), "Be kind.");
  });
});

test("the memory routes list, edit, share, delete and turn off", () => {
  withStore((store) => {
    const isBot = (id: string) => id === "b";
    const secrets = () => ({ KEY: "very-secret-value" });
    const m = store.add("b", "Likes tea");
    const list = memoryRoute(store, "GET", [], {}, isBot, secrets);
    assert.equal(list.status, 200);
    assert.deepEqual((list.body as { off: string[] }).off, []);

    const edited = memoryRoute(store, "PATCH", [m.id], { text: "Likes green tea" }, isBot, secrets);
    assert.equal(edited.status, 200);
    assert.equal(store.get(m.id)?.text, "Likes green tea");
    assert.equal(
      memoryRoute(store, "PATCH", [m.id], { text: "very-secret-value" }, isBot, secrets).status,
      400,
      "an edit can't save a secret",
    );
    assert.equal(memoryRoute(store, "PATCH", [m.id], { shared: true }, isBot, secrets).status, 200);
    assert.equal(store.get(m.id)?.botId, SHARED_MEMORY);

    assert.equal(memoryRoute(store, "PUT", ["bots", "b"], { enabled: false }, isBot, secrets).status, 200);
    assert.deepEqual(store.offBots(), ["b"]);
    assert.equal(memoryRoute(store, "PUT", ["bots", "zz"], { enabled: false }, isBot, secrets).status, 404);
    assert.equal(memoryRoute(store, "PUT", ["bots", "b"], { enabled: "no" }, isBot, secrets).status, 400);

    assert.equal(memoryRoute(store, "DELETE", [m.id], {}, isBot, secrets).status, 200);
    assert.equal(memoryRoute(store, "DELETE", [m.id], {}, isBot, secrets).status, 404);
    assert.equal(store.all().length, 0);
  });
});
