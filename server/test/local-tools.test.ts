// Bots' tools for the user's own computer (#112): their inputs make the right actions, results read plainly, the
// built-in loop and Claude's MCP server offer them only while the computer is connected, and they go through the
// run's local access (the user's rules or a card), never the loop's own approval card.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { LoopProvider } from "../src/agent/loop.ts";
import { SessionStore } from "../src/agent/sessions.ts";
import { describeResult, inputSchema, LOCAL_TOOLS } from "../src/local/tools.ts";
import { summarizeTool } from "../src/providers/claude.ts";
import { appTools, localTool } from "../src/providers/claude-cards.ts";
import { localTools } from "../src/tools/index.ts";
import type { LocalAccess, LocalAction, LocalResult, RunRequest } from "../src/types.ts";
import { Recorder } from "./contract/provider-contract.ts";
import { calls, ScriptedModel, says } from "./support/scripted-model.ts";

const dirs: string[] = [];
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const machine = { name: "Workstation", platform: "win32", shell: "PowerShell", localRoot: "C:\\Users\\me" };
const def = (name: string) => {
  const d = LOCAL_TOOLS.find((t) => t.name === name);
  if (!d) throw new Error(`no tool ${name}`);
  return d;
};

/** A computer that records what it was asked to do and answers with `result`. */
function fakeLocal(result: LocalResult = { ok: true, exitCode: 0, output: "hi" }) {
  const acts: LocalAction[] = [];
  const access: LocalAccess = {
    machine,
    act: async (action) => {
      acts.push(action);
      return result;
    },
  };
  return { access, acts };
}

test("local tools: inputs make actions; bad inputs say what's wrong", () => {
  assert.deepEqual(def("computer_run").action({ command: "git status", cwd: "Projects", timeout_seconds: 30 }), {
    kind: "exec",
    command: "git status",
    cwd: "Projects",
    timeoutMs: 30_000,
  });
  assert.equal(typeof def("computer_run").action({ command: " " }), "string");
  assert.equal(typeof def("computer_run").action({ command: "x", timeout_seconds: 5000 }), "string");
  assert.deepEqual(def("computer_list").action({}), { kind: "tool", name: "list", input: { path: "~" } });
  assert.deepEqual(def("computer_copy_to_workspace").action({ path: "a.txt", to: "in/a.txt" }), {
    kind: "upload",
    path: "a.txt",
    to: "in/a.txt",
  });
  assert.equal(typeof def("computer_save_from_workspace").action({ from: "r.md" }), "string");
  assert.deepEqual(inputSchema(def("computer_open")).required, ["path"]);
  assert.match(def("computer_run").description(machine), /PowerShell command on the user's computer "Workstation"/);
});

test("local tools: results read plainly, refusals say so", () => {
  const exec: LocalAction = { kind: "exec", command: "x" };
  assert.deepEqual(describeResult(exec, { ok: true, exitCode: 2, output: "boom" }), {
    ok: false,
    text: "Exit code 2\nboom",
  });
  assert.deepEqual(describeResult(exec, { ok: false, refused: true, message: "Not now." }), {
    ok: false,
    text: "Not allowed: Not now.",
  });
  const list: LocalAction = { kind: "tool", name: "list", input: { path: "~" } };
  const listed = describeResult(list, {
    ok: true,
    result: {
      path: "C:\\Users\\me",
      entries: [
        { name: "Projects", type: "folder" },
        { name: "a.txt", type: "file", size: 4 },
      ],
    },
  });
  assert.equal(listed.text, "C:\\Users\\me:\nProjects/\na.txt  4 B");
});

function loopRun(model: ScriptedModel, local?: LocalAccess) {
  const dir = mkdtempSync(join(tmpdir(), "local-tools-"));
  dirs.push(dir);
  const provider = new LoopProvider({ id: "fake", adapter: model, sessions: new SessionStore(dir), tools: localTools });
  const rec = new Recorder(() => ({ allow: true }));
  const req: RunRequest = {
    botId: "nova",
    botName: "Nova",
    prompt: "What's in my home folder?",
    workspaceDir: dir,
    instructions: "Be brief.",
    signal: new AbortController().signal,
    ...(local ? { local } : {}),
  };
  return provider.run(req, rec).then((outcome) => ({ outcome, rec }));
}

test("local tools in the loop: offered with a connected computer, run through its access, no loop card", async () => {
  const { access, acts } = fakeLocal();
  const model = new ScriptedModel([
    calls([{ id: "c1", name: "computer_run", input: { command: "dir" } }]),
    says("Done."),
  ]);
  const { outcome, rec } = await loopRun(model, access);
  assert.equal(outcome.status, "finished");
  assert.deepEqual(acts, [{ kind: "exec", command: "dir" }]);
  assert.equal(rec.approvals.length, 0, "the gate asks, not the loop");
  const offered = model.requests[0]?.tools.map((t) => t.name) ?? [];
  assert.deepEqual(offered.sort(), LOCAL_TOOLS.map((t) => t.name).sort());
  assert.match(model.requests[0]?.tools[0]?.description ?? "", /Workstation/);
  const toolReply = model.requests[1]?.messages.find((m) => m.role === "tool");
  assert.equal(toolReply?.role === "tool" ? toolReply.output : "", "Exit code 0\nhi");
});

test("local tools in the loop: not offered when no computer is connected", async () => {
  const model = new ScriptedModel([says("I can't reach your computer.")]);
  await loopRun(model);
  assert.deepEqual(model.requests[0]?.tools ?? [], []);
});

test("local tools for Claude: in the app's MCP server and allowed without Claude Code's card", async () => {
  const { access, acts } = fakeLocal({ ok: false, refused: true, message: "Not now." });
  const signal = new AbortController().signal;
  const none = () => ({});
  assert.equal(appTools({ kinds: [], ask: undefined, signal, workspaceDir: ".", secrets: none }), undefined);
  const app = appTools({
    kinds: [],
    ask: undefined,
    signal,
    workspaceDir: ".",
    secrets: none,
    local: access,
    requestApproval: async () => ({ allow: true }),
  });
  assert.deepEqual(app?.allowed.sort(), LOCAL_TOOLS.map((t) => `mcp__smarty__${t.name}`).sort());
  const run = localTool(def("computer_open"), access, async () => ({ allow: true }), signal);
  assert.deepEqual(await run({ path: "https://example.com" }), {
    content: [{ type: "text", text: "Not allowed: Not now." }],
    isError: true,
  });
  assert.deepEqual(acts, [{ kind: "tool", name: "open", input: { path: "https://example.com" } }]);
  assert.deepEqual(await run({}), {
    content: [{ type: "text", text: "Invalid input: path is required." }],
    isError: true,
  });
});

test("bot tools for Claude (#131): in the app's MCP server with or without a computer, allowed without a card", async () => {
  const signal = new AbortController().signal;
  const reads: unknown[] = [];
  const peers = {
    list: () => "The user's bots (2): …",
    read: (bot: string, turns: number) => (reads.push([bot, turns]), { ok: true, text: "chat" }),
    message: async () => ({ ok: true, text: "" }),
  };
  const app = appTools({
    kinds: [],
    ask: undefined,
    signal,
    workspaceDir: ".",
    secrets: () => ({}),
    peers,
    requestApproval: async () => ({ allow: true }),
  });
  assert.deepEqual(app?.allowed, ["mcp__smarty__list_bots", "mcp__smarty__read_bot_chat", "mcp__smarty__message_bot"]);
  assert.equal(summarizeTool("mcp__smarty__message_bot", { bot: "Starry", message: "hi" }, "."), "Messaging Starry");
});

test("local tools for Claude: the status row says what's happening on the user's computer", () => {
  assert.equal(
    summarizeTool("mcp__smarty__computer_run", { command: "git status" }, "."),
    "Running on your computer: git status",
  );
  assert.equal(summarizeTool("mcp__other__computer_run", {}, "."), "Using mcp__other__computer_run");
});

test("local tools: a listing in a shape the app can't read says so, instead of failing or looking empty", () => {
  const list: LocalAction = { kind: "tool", name: "list", input: { path: "~" } };
  for (const result of [{ entries: "oops" }, { entries: {} }, { entries: [{ name: 1 }] }, undefined]) {
    assert.equal(
      describeResult(list, { ok: true, result }).text,
      "The user's computer sent a listing this app can't read.",
    );
  }
  assert.equal(
    def("computer_run").summary({ command: `echo ${"x".repeat(200)}\nmore` }).length <=
      "Running on your computer: ".length + 80,
    true,
  );
});
