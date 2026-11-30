// Codex (#25): the provider contract and Codex's own behavior, on a scripted app-server that speaks the protocol.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import {
  type CodexConnection,
  CodexProvider,
  codexArgs,
  enabledMcpNames,
  findExecutable,
  shownCommand,
} from "../src/providers/codex.ts";
import type { ProviderEvent, RunCallbacks, RunRequest } from "../src/types.ts";
import { type ContractScenario, describeProviderContract } from "./contract/provider-contract.ts";

type Json = Record<string, unknown>;

interface Script {
  /** What a turn does: send notifications, ask for approvals (awaiting the answer), end the turn. */
  turn(server: ScriptedServer, threadId: string, turnId: string, prompt: string): Promise<void>;
}

/** A scripted `codex app-server`: answers setup requests, records what it was sent, and runs a turn script. */
class ScriptedServer implements CodexConnection {
  readonly requests: { method: string; params: Json }[] = [];
  readonly answers = new Map<number, unknown>();
  private lineFns: ((line: string) => void)[] = [];
  private exitFns: ((detail: string) => void)[] = [];
  private nextServerId = 1000;
  private waiting = new Map<number, (result: unknown) => void>();
  interrupted = false;
  closed = false;
  private readonly script: Script;
  private turnSeq = 0;

  constructor(script: Script) {
    this.script = script;
  }

  send(line: string): void {
    const msg = JSON.parse(line) as Json;
    if (typeof msg.method !== "string") {
      // An answer to one of our requests (an approval).
      const id = Number(msg.id);
      this.answers.set(id, msg.result ?? msg.error);
      this.waiting.get(id)?.(msg.result ?? { error: msg.error });
      return;
    }
    const params = (msg.params ?? {}) as Json;
    this.requests.push({ method: msg.method, params });
    if (msg.id === undefined) return;
    const reply = (result: unknown) => this.emit({ jsonrpc: "2.0", id: msg.id, result });
    switch (msg.method) {
      case "initialize":
        reply({ userAgent: "scripted" });
        return;
      case "thread/start":
        reply({ thread: { id: "thread-new" } });
        return;
      case "thread/resume":
        // Like Codex: a resumed thread replays its last turn's usage before the new turn starts.
        this.notify("thread/tokenUsage/updated", {
          threadId: params.threadId,
          turnId: "turn-old",
          tokenUsage: { last: { inputTokens: 5000, outputTokens: 50 } },
        });
        reply({ thread: { id: params.threadId } });
        return;
      case "thread/fork":
        reply({ thread: { id: `${String(params.threadId)}-fork` } });
        return;
      case "model/list":
        reply({ data: [{ id: "gpt-a" }, { id: "gpt-hidden", hidden: true }, { id: "gpt-b" }] });
        return;
      case "turn/start": {
        const turnId = `turn-${++this.turnSeq}`;
        reply({ turn: { id: turnId, status: "inProgress" } });
        const input = (params.input as Json[] | undefined)?.[0];
        void this.script.turn(this, String(params.threadId), turnId, String(input?.text ?? ""));
        return;
      }
      case "turn/interrupt":
        this.interrupted = true;
        reply({});
        this.notify("turn/completed", {
          threadId: params.threadId,
          turn: { id: params.turnId, status: "interrupted", error: null },
        });
        return;
      default:
        this.emit({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "unknown" } });
    }
  }

  onLine(fn: (line: string) => void): void {
    this.lineFns.push(fn);
  }
  onExit(fn: (detail: string) => void): void {
    this.exitFns.push(fn);
  }
  close(): void {
    this.closed = true;
  }

  emit(msg: Json): void {
    setImmediate(() => {
      for (const fn of this.lineFns) fn(JSON.stringify(msg));
    });
  }
  notify(method: string, params: Json): void {
    this.emit({ jsonrpc: "2.0", method, params });
  }
  /** Sends a server request and resolves with the client's answer. */
  ask(method: string, params: Json): Promise<unknown> {
    const id = this.nextServerId++;
    return new Promise((resolve) => {
      this.waiting.set(id, resolve);
      this.emit({ jsonrpc: "2.0", id, method, params });
    });
  }
  die(detail: string): void {
    for (const fn of this.exitFns) fn(detail);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A reply streamed in words, then completed, with usage, then the turn's end. */
async function reply(s: ScriptedServer, threadId: string, turnId: string, words: string[], delayMs = 1) {
  for (const [i, w] of words.entries()) {
    if (s.interrupted) return;
    await sleep(delayMs);
    if (s.interrupted) return;
    s.notify("item/agentMessage/delta", { threadId, turnId, itemId: "msg-1", delta: (i ? " " : "") + w });
  }
  s.notify("item/completed", { threadId, turnId, item: { type: "agentMessage", id: "msg-1", text: words.join(" ") } });
  s.notify("thread/tokenUsage/updated", {
    threadId,
    turnId,
    tokenUsage: { last: { inputTokens: 100, outputTokens: 7 }, total: { inputTokens: 999, outputTokens: 99 } },
  });
  s.notify("turn/completed", { threadId, turn: { id: turnId, status: "completed", error: null } });
}

const SCRIPTS: Record<ContractScenario, Script> = {
  reply: { turn: (s, t, turn) => reply(s, t, turn, ["Hi", "there."]) },
  slow: { turn: (s, t, turn) => reply(s, t, turn, ["one", "two", "three", "four", "five", "six"], 200) },
  fail: {
    turn: async (s, t, turn) => {
      s.notify("turn/completed", {
        threadId: t,
        turn: { id: turn, status: "failed", error: { message: "Scripted failure." } },
      });
    },
  },
  tool: {
    turn: async (s, t, turn) => {
      const answer = (await s.ask("item/commandExecution/requestApproval", {
        threadId: t,
        turnId: turn,
        itemId: "cmd-1",
        command: "echo hello",
        cwd: ".",
      })) as Json;
      const accepted = answer.decision === "accept";
      if (answer.decision === "cancel") return;
      s.notify("item/started", {
        threadId: t,
        turnId: turn,
        item: { type: "commandExecution", id: "cmd-1", command: "echo hello", status: "inProgress" },
      });
      s.notify("item/completed", {
        threadId: t,
        turnId: turn,
        item: {
          type: "commandExecution",
          id: "cmd-1",
          command: "echo hello",
          status: accepted ? "completed" : "declined",
          exitCode: accepted ? 0 : null,
        },
      });
      await reply(s, t, turn, [accepted ? "Done." : "Okay, skipped."]);
    },
  },
};

describeProviderContract("codex", {
  create: (scenario) =>
    new CodexProvider({ connect: async () => new ScriptedServer(SCRIPTS[scenario]), stopGraceMs: 300 }),
});

// ---------- Codex specifics

function runWith(
  script: Script,
  extra: Partial<RunRequest> = {},
  answer: RunCallbacks["requestApproval"] = async () => ({ allow: true }),
) {
  const server = new ScriptedServer(script);
  const events: ProviderEvent[] = [];
  const asked: string[] = [];
  const provider = new CodexProvider({ connect: async () => server, stopGraceMs: 300 });
  const controller = new AbortController();
  const done = provider.run(
    {
      botId: "b",
      botName: "B",
      prompt: "hello",
      workspaceDir: "/work",
      instructions: "Be brief.",
      signal: controller.signal,
      ...extra,
    },
    {
      emit: (e) => events.push(e),
      requestApproval: async (r, s) => {
        asked.push(r.summary);
        return answer(r, s);
      },
    },
  );
  return { server, events, asked, done, controller };
}

test("codex: a new run starts a thread in the bot's workspace, untrusted and sandboxed, and reports usage and a checkpoint", async () => {
  const r = runWith(SCRIPTS.reply);
  const outcome = await r.done;
  assert.equal(outcome.status, "finished");
  assert.equal(outcome.sessionId, "thread-new");
  const start = r.server.requests.find((q) => q.method === "thread/start")?.params;
  assert.deepEqual(
    {
      cwd: start?.cwd,
      approvalPolicy: start?.approvalPolicy,
      sandbox: start?.sandbox,
      dev: start?.developerInstructions,
    },
    {
      cwd: "/work",
      approvalPolicy: "untrusted",
      sandbox: "workspace-write",
      dev: "Be brief.\n\nThe user's computer isn't connected right now, so the computer_* tools won't work.",
    },
  );
  assert.deepEqual(
    r.events.filter((e) => e.type === "usage" || e.type === "checkpoint"),
    [
      { type: "usage", inputTokens: 100, outputTokens: 7 },
      { type: "checkpoint", at: "turn-1" },
    ],
  );
  assert.equal(r.server.closed, true, "the process is closed when the run ends");
});

test("codex: a session resumes its thread, and resumeAt forks it at that turn", async () => {
  const resumed = runWith(SCRIPTS.reply, { sessionId: "thread-7" });
  assert.equal((await resumed.done).sessionId, "thread-7");
  assert.ok(resumed.server.requests.some((q) => q.method === "thread/resume" && q.params.threadId === "thread-7"));
  assert.deepEqual(
    resumed.events.filter((e) => e.type === "usage"),
    [{ type: "usage", inputTokens: 100, outputTokens: 7 }],
    "the replayed usage of an earlier turn isn't counted again",
  );
  const forked = runWith(SCRIPTS.reply, { sessionId: "thread-7", resumeAt: "turn-3" });
  assert.equal((await forked.done).sessionId, "thread-7-fork");
  const fork = forked.server.requests.find((q) => q.method === "thread/fork")?.params;
  assert.deepEqual([fork?.threadId, fork?.lastTurnId], ["thread-7", "turn-3"]);
});

test("codex: approvals become cards, a denial declines, and Stop during one cancels", async () => {
  const allowed = runWith(SCRIPTS.tool);
  await allowed.done;
  assert.deepEqual(allowed.asked, ["Running echo hello"]);
  assert.deepEqual([...allowed.server.answers.values()], [{ decision: "accept" }]);

  const denied = runWith(SCRIPTS.tool, {}, async () => ({ allow: false, reason: "no" }));
  await denied.done;
  assert.deepEqual([...denied.server.answers.values()], [{ decision: "decline" }]);

  let stop: () => void = () => {};
  const stopped = runWith(SCRIPTS.tool, {}, (_r, signal) => {
    const answer = new Promise<{ allow: false; reason: string }>((resolve) =>
      signal.addEventListener("abort", () => resolve({ allow: false, reason: "The run was stopped." }), { once: true }),
    );
    stop(); // The user presses Stop while the card is waiting.
    return answer;
  });
  stop = () => stopped.controller.abort();
  const outcome = await stopped.done;
  assert.equal(outcome.status, "interrupted");
  await sleep(20);
  assert.deepEqual([...stopped.server.answers.values()], [{ decision: "cancel" }]);
  assert.equal(stopped.server.interrupted, true, "the turn was interrupted");
});

test("codex: an unexpected exit fails the run with what Codex said; unsupported requests get an error", async () => {
  const dying = runWith({ turn: async (s) => s.die("Not signed in. Run codex login.") });
  const outcome = await dying.done;
  assert.equal(outcome.status, "failed");
  assert.match(outcome.error ?? "", /Not signed in/);

  const asking = runWith({
    turn: async (s, t, turn) => {
      const answer = await s.ask("item/tool/requestUserInput", { threadId: t, turnId: turn });
      assert.ok((answer as Json).error, "an error, not a made-up answer");
      await reply(s, t, turn, ["Fine."]);
    },
  });
  assert.equal((await asking.done).status, "finished");
});

test("codex: listModels lists the signed-in Codex's visible models", async () => {
  const provider = new CodexProvider({ connect: async () => new ScriptedServer(SCRIPTS.reply) });
  assert.deepEqual(await provider.listModels(new AbortController().signal), ["gpt-a", "gpt-b"]);
});

test("codex: every run switches off plugins, hooks, the notify program and the user's MCP servers", () => {
  const args = codexArgs(["paper", "node_repl"]);
  for (const f of ["plugins", "apps", "computer_use", "browser_use", "hooks"]) {
    assert.ok(args.join(" ").includes(`--disable ${f}`), f);
  }
  assert.ok(args.includes("notify=[]"));
  assert.ok(args.includes("mcp_servers.paper.enabled=false"));
  assert.ok(args.includes("mcp_servers.node_repl.enabled=false"));
  // A name `-c` can't address would stay on, so the run refuses to start rather than skip it.
  assert.throws(() => codexArgs(["paper", "my.tools"]), /can't switch off/);
  assert.throws(() => codexArgs(["bad name;rm"]), /can't switch off/);
});

test("codex: the MCP list is read strictly, and a server is on unless it says it's off", () => {
  assert.deepEqual(
    enabledMcpNames(JSON.stringify([{ name: "a", enabled: true }, { name: "b" }, { name: "c", enabled: false }])),
    ["a", "b"],
  );
  assert.deepEqual(enabledMcpNames("[]"), []);
  for (const odd of ['{"servers":[]}', "not json", '[{"enabled":true}]']) {
    assert.throws(() => enabledMcpNames(odd), /form this app doesn't read/, odd);
  }
});

test("codex: Codex counts as set up only when its executable is found", () => {
  const dir = join("tools", "bin");
  const exe = join(dir, process.platform === "win32" ? "codex.exe" : "codex");
  const exists = (p: string) => p === exe;
  assert.equal(findExecutable("codex", { PATH: dir, PATHEXT: ".EXE" }, exists), exe);
  assert.equal(findExecutable("codex", { PATH: join("elsewhere") }, exists), undefined);
  assert.equal(findExecutable(exe, {}, exists), exe, "a path is checked as it is");
  assert.equal(new CodexProvider({ command: join("no", "such", "codex") }).info().configured, false);
});

test("codex: Stop while Codex is starting ends the run without opening a thread", async () => {
  const controller = new AbortController();
  let server: ScriptedServer | undefined;
  const provider = new CodexProvider({
    connect: async (_cwd, signal) => {
      controller.abort();
      assert.equal(signal.aborted, true, "connect gets the run's signal");
      server = new ScriptedServer(SCRIPTS.reply);
      return server;
    },
  });
  const outcome = await provider.run(
    { botId: "b", botName: "B", prompt: "hi", workspaceDir: "/work", instructions: "", signal: controller.signal },
    { emit: () => {}, requestApproval: async () => ({ allow: true }) },
  );
  assert.equal(outcome.status, "interrupted");
  assert.deepEqual(server?.requests, [], "nothing was sent to Codex");
  assert.equal(server?.closed, true);
});

test("codex: a turn without an id fails; a block that streamed only spaces still gets its final text", async () => {
  class NoTurnId extends ScriptedServer {
    override emit(msg: Json): void {
      const result = msg.result as Json | undefined;
      if (result && typeof result === "object" && "turn" in result) super.emit({ ...msg, result: { turn: {} } });
      else super.emit(msg);
    }
  }
  const provider = new CodexProvider({ connect: async () => new NoTurnId({ turn: async () => {} }) });
  const outcome = await provider.run(
    {
      botId: "b",
      botName: "B",
      prompt: "hi",
      workspaceDir: "/work",
      instructions: "",
      signal: new AbortController().signal,
    },
    { emit: () => {}, requestApproval: async () => ({ allow: true }) },
  );
  assert.equal(outcome.status, "failed");
  assert.match(outcome.error ?? "", /didn't start a turn/);

  const blank = runWith({
    turn: async (s, t, turn) => {
      s.notify("item/agentMessage/delta", { threadId: t, turnId: turn, itemId: "m", delta: "\n" });
      s.notify("item/completed", { threadId: t, turnId: turn, item: { type: "agentMessage", id: "m", text: "\n" } });
      s.notify("turn/completed", { threadId: t, turn: { id: turn, status: "completed", error: null } });
    },
  });
  await blank.done;
  assert.deepEqual(
    blank.events.filter((e) => e.type === "text"),
    [{ type: "text", blockId: "m", text: "\n" }],
  );
});

test("codex: a forked thread's events that come before Codex's answer aren't dropped", async () => {
  class EarlyFork extends ScriptedServer {
    override send(line: string): void {
      const msg = JSON.parse(line) as Json;
      if (msg.method === "thread/fork") {
        // The new thread's first event, sent before the reply to thread/fork.
        this.notify("item/agentMessage/delta", {
          threadId: "thread-7-fork",
          turnId: "turn-1",
          itemId: "e",
          delta: "Early",
        });
      }
      super.send(line);
    }
  }
  const server = new EarlyFork(SCRIPTS.reply);
  const events: ProviderEvent[] = [];
  const outcome = await new CodexProvider({ connect: async () => server }).run(
    {
      botId: "b",
      botName: "B",
      prompt: "hi",
      workspaceDir: "/work",
      instructions: "",
      signal: new AbortController().signal,
      sessionId: "thread-7",
      resumeAt: "turn-3",
    },
    { emit: (e) => events.push(e), requestApproval: async () => ({ allow: true }) },
  );
  assert.equal(outcome.sessionId, "thread-7-fork");
  assert.ok(events.some((e) => e.type === "text_delta" && e.text === "Early"));
});

test("codex: a command Codex wraps in PowerShell is shown as the user would type it", () => {
  const ps = String.raw`"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe" -Command 'echo hi'`;
  assert.equal(shownCommand(ps), "echo hi");
  assert.equal(shownCommand(String.raw`pwsh.exe -NoProfile -Command 'echo ''quoted'''`), "echo 'quoted'");
  assert.equal(shownCommand("ls -la"), "ls -la", "anything else as it is");
  const doubled = String.raw`"C:\WINDOWS\powershell.exe" -NoProfile -Command "type C:\Windows\win.ini"`;
  assert.equal(shownCommand(doubled), String.raw`type C:\Windows\win.ini`);
  // Not Codex's form: something follows the quoted part, so the whole line shows.
  const tricky = "powershell -Command 'echo a' ; Remove-Item x ; 'b'";
  assert.equal(shownCommand(tricky), tricky);
  // In the bot's container (Linux).
  assert.equal(shownCommand("/bin/bash -lc 'uname -s; pwd'"), "uname -s; pwd");
  assert.equal(shownCommand(String.raw`/bin/bash -lc 'echo '\''hi'\'''`), "echo 'hi'");
  const tail = "/bin/bash -lc 'echo a' ; rm -rf x";
  assert.equal(shownCommand(tail), tail, "something after the quoted part: shown whole");
});

test("codex: in the bot's container the thread works in its home, with the container as its sandbox", async () => {
  const sandbox = { cli: "podman", container: "c", home: "/home/box", shell: "bash" as const, signinDir: "/x/signin" };
  const seen: unknown[] = [];
  const server = new ScriptedServer(SCRIPTS.reply);
  const outcome = await new CodexProvider({
    connect: async (_cwd, _signal, sb) => {
      seen.push(sb);
      return server;
    },
  }).run(
    {
      botId: "b",
      botName: "B",
      prompt: "hi",
      workspaceDir: "/work",
      instructions: "",
      sandbox,
      signal: new AbortController().signal,
    },
    { emit: () => {}, requestApproval: async () => ({ allow: true }) },
  );
  assert.equal(outcome.status, "finished");
  assert.deepEqual(seen, [sandbox], "connect is told about the container");
  const start = server.requests.find((q) => q.method === "thread/start")?.params;
  assert.deepEqual(
    [start?.cwd, start?.sandbox, start?.approvalPolicy],
    ["/home/box", "danger-full-access", "untrusted"],
  );
});

test("codex: a thread this Codex doesn't have (a bot newly in a container) starts a new one, not a failure", async () => {
  class NoSuchThread extends ScriptedServer {
    override send(line: string): void {
      const msg = JSON.parse(line) as Json;
      if (msg.method === "thread/resume") {
        this.emit({ jsonrpc: "2.0", id: msg.id, error: { code: -32600, message: "thread not found" } });
        return;
      }
      super.send(line);
    }
  }
  const server = new NoSuchThread(SCRIPTS.reply);
  const warn = console.warn;
  console.warn = () => {};
  try {
    const outcome = await new CodexProvider({ connect: async () => server }).run(
      {
        botId: "b",
        botName: "B",
        prompt: "hi",
        workspaceDir: "/w",
        instructions: "",
        sessionId: "old",
        signal: new AbortController().signal,
      },
      { emit: () => {}, requestApproval: async () => ({ allow: true }) },
    );
    assert.deepEqual(outcome, { status: "finished", sessionId: "thread-new" });
  } finally {
    console.warn = warn;
  }
});

// ---------- Tools for the user's computer (#114)

const machine = { name: "Workstation", platform: "win32", shell: "PowerShell", localRoot: "C:Usersme" };

/** A turn that calls computer_list through Codex's dynamic tools, then replies with what it got. */
const LIST_TURN: Script = {
  turn: async (s, t, turn) => {
    const item = { type: "dynamicToolCall", id: "dyn-1", tool: "computer_list", arguments: { path: "D:/" } };
    s.notify("item/started", { threadId: t, turnId: turn, item: { ...item, status: "inProgress" } });
    const answer = (await s.ask("item/tool/call", {
      threadId: t,
      turnId: turn,
      callId: "dyn-1",
      namespace: null,
      tool: "computer_list",
      arguments: { path: "D:/" },
    })) as { success: boolean; contentItems: { text: string }[] };
    s.notify("item/completed", {
      threadId: t,
      turnId: turn,
      item: { ...item, status: answer.success ? "completed" : "failed", success: answer.success },
    });
    await reply(s, t, turn, [answer.contentItems[0]?.text ?? ""]);
  },
};

test("codex: a new thread gets the app's tools (the user's computer, other bots, routines), and Codex is told about them", async () => {
  const r = runWith(SCRIPTS.reply);
  await r.done;
  const init = r.server.requests.find((q) => q.method === "initialize")?.params;
  assert.deepEqual(init?.capabilities, { experimentalApi: true });
  const tools = r.server.requests.find((q) => q.method === "thread/start")?.params.dynamicTools as Json[];
  assert.deepEqual(
    tools.map((t) => t.name),
    [
      "computer_run",
      "computer_copy_to_workspace",
      "computer_save_from_workspace",
      "computer_list",
      "computer_open",
      "list_bots",
      "read_bot_chat",
      "message_bot",
      "list_routines",
      "create_routine",
      "update_routine",
      "delete_routine",
    ],
  );
  assert.match(String(tools[0]?.description), /when it's connected/, "a description that names no computer");

  const resumed = runWith(SCRIPTS.reply, { sessionId: "thread-7" });
  await resumed.done;
  const params = resumed.server.requests.find((q) => q.method === "thread/resume")?.params;
  assert.equal(params?.dynamicTools, undefined, "a resumed thread keeps the tools it started with");
});

test("codex: a tool call goes through the run's local access, and shows as a step", async () => {
  const acts: unknown[] = [];
  const local = {
    machine,
    act: async (action: unknown) => {
      acts.push(action);
      return { ok: true as const, result: { path: "D:/", entries: [{ name: "Projects", type: "folder" }] } };
    },
  };
  const r = runWith(LIST_TURN, { local });
  assert.equal((await r.done).status, "finished");
  assert.deepEqual(acts, [{ kind: "tool", name: "list", input: { path: "D:/" } }]);
  const start = r.server.requests.find((q) => q.method === "thread/start")?.params;
  assert.match(String(start?.developerInstructions), /computer "Workstation": platform win32, shell PowerShell/);
  const tools = start?.dynamicTools as Json[];
  assert.doesNotMatch(String(tools[0]?.description), /Workstation/, "the tools name no computer: it may change");
  assert.deepEqual(
    r.events.filter((e) => e.type === "tool_start" || e.type === "tool_end"),
    [
      { type: "tool_start", toolUseId: "dyn-1", tool: "computer_list", summary: "Listing D:/ on your computer" },
      { type: "tool_end", toolUseId: "dyn-1", ok: true },
    ],
  );
  const text = r.events.filter((e) => e.type === "text").map((e) => (e.type === "text" ? e.text : ""));
  assert.match(text.join(""), /Projects\//);
});

test("codex: without the user's computer connected, a tool call says so", async () => {
  const r = runWith(LIST_TURN);
  assert.equal((await r.done).status, "finished");
  const end = r.events.find((e) => e.type === "tool_end");
  assert.deepEqual(end, { type: "tool_end", toolUseId: "dyn-1", ok: false });
  const text = r.events.filter((e) => e.type === "text").map((e) => (e.type === "text" ? e.text : ""));
  assert.match(text.join(""), /isn't connected/);
});

// ---------- Tools for the user's other bots (#131)

test("codex: a bot tool call goes to the run's peers, and shows as a step", async () => {
  const turn: Script = {
    turn: async (s, t, turnId) => {
      const item = { type: "dynamicToolCall", id: "dyn-2", tool: "read_bot_chat", arguments: { bot: "Starry" } };
      s.notify("item/started", { threadId: t, turnId, item: { ...item, status: "inProgress" } });
      const answer = (await s.ask("item/tool/call", {
        threadId: t,
        turnId,
        callId: "dyn-2",
        namespace: null,
        tool: "read_bot_chat",
        arguments: { bot: "Starry", turns: 2 },
      })) as { success: boolean; contentItems: { text: string }[] };
      s.notify("item/completed", {
        threadId: t,
        turnId,
        item: { ...item, status: answer.success ? "completed" : "failed", success: answer.success },
      });
      await reply(s, t, turnId, [answer.contentItems[0]?.text ?? ""]);
    },
  };
  const reads: [string, number][] = [];
  const peers = {
    list: () => "",
    read: (bot: string, turns: number) => {
      reads.push([bot, turns]);
      return { ok: true, text: "Starry's chat: writing the report" };
    },
    message: async () => ({ ok: true, text: "" }),
  };
  const r = runWith(turn, { peers });
  assert.equal((await r.done).status, "finished");
  assert.deepEqual(reads, [["Starry", 2]]);
  assert.deepEqual(
    r.events.find((e) => e.type === "tool_start"),
    {
      type: "tool_start",
      toolUseId: "dyn-2",
      tool: "read_bot_chat",
      summary: "Reading Starry's chat",
    },
  );
  const text = r.events.filter((e) => e.type === "text").map((e) => (e.type === "text" ? e.text : ""));
  assert.match(text.join(""), /writing the report/);
});
