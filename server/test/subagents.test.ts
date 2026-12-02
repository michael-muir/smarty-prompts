// Helpers (subagents, #260): restricted tools, the same approvals, the result in the chat, and Stop.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { offeredTools } from "../src/agent/loop.ts";
import { BotRegistry } from "../src/bots.ts";
import { LocalFolderComputers } from "../src/computer.ts";
import { Gateway } from "../src/gateway.ts";
import type { ProviderRegistry } from "../src/providers/index.ts";
import { DELEGATE_TOOL } from "../src/tasks/subagents.ts";
import { defaultTools, delegateTool } from "../src/tools/index.ts";
import { TranscriptStore } from "../src/transcript.ts";
import type {
  AgentProvider,
  RunCallbacks,
  RunOutcome,
  RunRequest,
  SubagentResult,
  TranscriptEntry,
} from "../src/types.ts";

type Script = (req: RunRequest, cb: RunCallbacks) => Promise<RunOutcome>;

/** The parent runs `parent`; a helper (a request with allowedTools) runs `child`. */
class ScriptedProvider implements AgentProvider {
  readonly id = "fake" as const;
  readonly requests: RunRequest[] = [];
  private readonly parent: Script;
  private readonly child: Script;
  constructor(parent: Script, child: Script) {
    this.parent = parent;
    this.child = child;
  }
  run(req: RunRequest, cb: RunCallbacks): Promise<RunOutcome> {
    this.requests.push(req);
    return req.allowedTools ? this.child(req, cb) : this.parent(req, cb);
  }
}

function setup(provider: ScriptedProvider) {
  const dir = mkdtempSync(join(tmpdir(), "smarty-subagents-"));
  const bots = new BotRegistry(dir, [
    { id: "nova", name: "Nova", provider: "fake", avatar: { shape: "star", color: "blue" } },
  ]);
  const store = new TranscriptStore(dir);
  const providers: ProviderRegistry = new Map([["fake", provider]]);
  const gateway = new Gateway(bots, store, providers, new LocalFolderComputers(dir));
  return {
    store,
    gateway,
    cleanup: () => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
  };
}

const helperEntries = (entries: TranscriptEntry[]) =>
  entries.flatMap((e) => (e.body.kind === "subagent_result" ? [e.body] : []));

test("delegate: the helper gets only the named tools (never delegate), a fresh session, and reports back", async () => {
  let got: SubagentResult | undefined;
  const provider = new ScriptedProvider(
    async (req, cb) => {
      assert.ok(req.subagents, "a run can start helpers");
      got = await req.subagents.run("Count the files", ["read_file", "list_files", DELEGATE_TOOL], req.signal);
      cb.emit({ type: "text", blockId: "p", text: "Done." });
      return { status: "finished" };
    },
    async (_req, cb) => {
      cb.emit({ type: "text_delta", blockId: "a", text: "Looking" });
      cb.emit({ type: "text_delta", blockId: "b", text: "There are " });
      cb.emit({ type: "text_delta", blockId: "b", text: "3 files." });
      return { status: "finished" };
    },
  );
  const t = setup(provider);
  try {
    await t.gateway.sendMessage("nova", "hi").then((s) => s.done);
    const child = provider.requests[1];
    assert.ok(child);
    assert.deepEqual(child.allowedTools, ["read_file", "list_files"]);
    assert.equal(child.subagents, undefined, "no helpers of its own");
    assert.equal(child.sessionId, undefined, "a fresh conversation");
    assert.equal(child.prompt, "Count the files");
    assert.equal(child.workspaceDir, provider.requests[0]?.workspaceDir, "the same computer");
    const cb: RunCallbacks = { emit: () => {}, requestApproval: async () => ({ allow: false, reason: "no" }) };
    assert.deepEqual(
      offeredTools(defaultTools(), child, cb).map((x) => x.spec.name),
      ["read_file", "list_files"],
      "the loop offers only those",
    );
    assert.deepEqual(got, { state: "finished", summary: "There are 3 files." });
    const entries = t.store.list("nova");
    assert.deepEqual(helperEntries(entries), [
      {
        kind: "subagent_result",
        goal: "Count the files",
        tools: ["read_file", "list_files"],
        state: "finished",
        summary: "There are 3 files.",
      },
    ]);
    assert.ok(
      !entries.some((e) => e.body.kind === "assistant_text" && e.body.text.includes("3 files")),
      "the helper's words aren't the bot's",
    );
  } finally {
    t.cleanup();
  }
});

test("delegate: the helper's calls ask on the parent's cards in the same chat", async () => {
  const provider = new ScriptedProvider(
    async (req) => {
      await req.subagents?.run("Write a file", ["write_file"], req.signal);
      return { status: "finished" };
    },
    async (req, cb) => {
      const d = await cb.requestApproval(
        { tool: "write_file", summary: "Writing a.txt", input: { path: "a.txt" } },
        req.signal,
      );
      cb.emit({ type: "text", blockId: "x", text: d.allow ? "Wrote it." : "Not allowed." });
      return { status: "finished" };
    },
  );
  const t = setup(provider);
  try {
    const unsubscribe = t.store.subscribe("nova", (e) => {
      if (e.body.kind === "approval" && e.body.state === "pending")
        t.gateway.answerApproval("nova", e.id, { allow: true });
    });
    await t.gateway.sendMessage("nova", "hi").then((s) => s.done);
    unsubscribe();
    const entries = t.store.list("nova");
    assert.ok(entries.some((e) => e.body.kind === "approval" && e.body.state === "approved"));
    assert.equal(helperEntries(entries)[0]?.summary, "Wrote it.");
  } finally {
    t.cleanup();
  }
});

test("delegate: Stop on the parent stops the helper, and the chat says so", async () => {
  let started: () => void = () => {};
  const helperStarted = new Promise<void>((r) => {
    started = r;
  });
  let childSignal: AbortSignal | undefined;
  const provider = new ScriptedProvider(
    async (req) => {
      const r = await req.subagents?.run("Wait", ["read_file"], new AbortController().signal);
      assert.equal(r?.state, "interrupted");
      return { status: "interrupted" };
    },
    (req) => {
      childSignal = req.signal;
      started();
      return new Promise((resolve) =>
        req.signal.addEventListener("abort", () => resolve({ status: "interrupted" }), { once: true }),
      );
    },
  );
  const t = setup(provider);
  try {
    const run = await t.gateway.sendMessage("nova", "hi");
    await helperStarted;
    assert.ok(t.gateway.interrupt("nova"));
    await run.done;
    assert.equal(childSignal?.aborted, true);
    assert.equal(helperEntries(t.store.list("nova"))[0]?.state, "interrupted");
  } finally {
    t.cleanup();
  }
});

test("delegate tool: checks its input, needs helpers, and passes the result on", async () => {
  const signal = new AbortController().signal;
  assert.equal(delegateTool.approval, "none", "the helper's own calls are what ask");
  assert.equal(delegateTool.available?.({}), false);
  assert.equal(delegateTool.available?.({ subagents: true }), true);
  await assert.rejects(delegateTool.run({ goal: "x", tools: "read_file" }, { workspaceDir: ".", signal }), /tools/);
  assert.equal((await delegateTool.run({ goal: "x", tools: [] }, { workspaceDir: ".", signal })).ok, false);
  const asked: string[][] = [];
  const ok = await delegateTool.run(
    { goal: "Sum up", tools: ["read_file"] },
    {
      workspaceDir: ".",
      signal,
      subagents: {
        run: async (_goal, tools) => {
          asked.push([...tools]);
          return { state: "finished", summary: "All good." };
        },
      },
    },
  );
  assert.deepEqual(asked, [["read_file"]]);
  assert.equal(ok.ok, true);
  assert.match(ok.output, /All good\./);
});
