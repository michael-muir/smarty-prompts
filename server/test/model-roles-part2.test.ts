// Tests for #165 part 2: restart-safe pauses, account roles, the roles routes, and routine roles reaching runs.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AgentMessage } from "@mariozechner/pi-agent-core";
import { parseRoles, RolesStore } from "../src/agent/roles-store.ts";
import { SessionStore } from "../src/agent/sessions.ts";
import { BotRegistry } from "../src/bots.ts";
import { LocalFolderComputers } from "../src/computer.ts";
import { Gateway } from "../src/gateway.ts";
import { createHttpServer } from "../src/http.ts";
import { Credentials, MemoryKeyStore } from "../src/keys.ts";
import { PAUSED_RESULT, PiProvider, type PiTarget } from "../src/providers/pi.ts";
import { RoutineStore } from "../src/routines/store.ts";
import { MemorySecretStore } from "../src/secrets.ts";
import type { Tool } from "../src/tools/index.ts";
import { TranscriptStore } from "../src/transcript.ts";
import type { AgentProvider, RunOutcome, RunRequest } from "../src/types.ts";
import type { EmulatorRequest, Turn } from "./emulators/model/script.ts";
import { ModelEmulator } from "./emulators/model/server.ts";

const dirs: string[] = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "smarty-roles2-"));
  dirs.push(d);
  return d;
};

let behave: (req: EmulatorRequest) => Turn = () => ({ text: "unset" });
const emulator = new ModelEmulator((req) => behave(req));
let root = "";
before(async () => {
  root = await emulator.start();
});
after(async () => {
  await emulator.stop();
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test("pause: a run cut off at an approval resumes on its pinned model, answering the waiting call by its id", async () => {
  let wrote = 0;
  const writeTool: Tool = {
    spec: { name: "write_it", description: "Write", inputSchema: { type: "object", properties: {} } },
    approval: "ask",
    summarize: () => "Writing",
    run: async () => {
      wrote += 1;
      return { ok: true, output: "written" };
    },
  };
  behave = (req) =>
    req.messages.at(-1)?.role === "tool" || req.messages.at(-1)?.text.includes("cut off")
      ? { text: `Carried on with ${req.model}.` }
      : { toolCalls: [{ id: "call_w", name: "write_it", args: {} }] };
  const target = (model: string): PiTarget => ({
    connection: { id: "local", kind: "openai-compatible", baseUrl: `${root}/v1`, models: [] },
    model,
  });
  const dataDir = tempDir();
  const sessions = () => new SessionStore<AgentMessage>(dataDir, "pi-sessions");
  const request = (extra: Partial<RunRequest>): RunRequest => ({
    botId: "b",
    botName: "B",
    prompt: "write it",
    workspaceDir: dataDir,
    instructions: "",
    signal: new AbortController().signal,
    ...extra,
  });

  // The app stops while the approval card waits.
  const first = new PiProvider({
    id: "ollama",
    sessions: sessions(),
    target: () => target("pinned-model"),
    tools: [writeTool],
    maxRetries: 0,
  });
  const controller = new AbortController();
  let checkpoint = "";
  const cut: RunOutcome = await first.run(request({ signal: controller.signal }), {
    emit: (e) => {
      if (e.type === "checkpoint" && !checkpoint) checkpoint = e.at;
    },
    requestApproval: (_r, signal) =>
      new Promise((resolve) => {
        setTimeout(() => controller.abort(), 20);
        signal.addEventListener("abort", () => resolve({ allow: false, reason: "The run was stopped." }));
      }),
  });
  assert.equal(cut.status, "interrupted");
  assert.ok(cut.sessionId);
  assert.equal(checkpoint, "2", "saved before the wait: the prompt and the model's call");
  assert.ok(sessions().loadNote(cut.sessionId, "pause"), "the pause note survives the stop");
  // A crash leaves the session as it was saved at the wait: put it back to that point.
  const atWait = sessions().load(cut.sessionId).slice(0, Number(checkpoint));
  sessions().save(cut.sessionId, atWait);

  // After a restart the bot's model has changed, but the resume keeps the pinned one.
  const second = new PiProvider({
    id: "ollama",
    sessions: sessions(),
    target: () => target("new-model"),
    tools: [writeTool],
    maxRetries: 0,
  });
  const resumed = await second.run(
    request({ sessionId: cut.sessionId, resuming: true, prompt: "Your last reply was cut off. Continue." }),
    { emit: () => {}, requestApproval: async () => ({ allow: true }) },
  );
  assert.equal(resumed.status, "finished");
  const last = emulator.requests.at(-1);
  assert.equal(last?.model, "pinned-model");
  const result = last?.messages.find((m) => m.role === "tool");
  assert.equal(result?.toolResultFor, "call_w");
  assert.equal(result?.text, PAUSED_RESULT);
  assert.equal(wrote, 0, "the waiting call never ran");
  assert.equal(sessions().loadNote(cut.sessionId, "pause"), undefined, "the note is used up");

  // A normal next message doesn't pin anything.
  await second.run(request({ sessionId: cut.sessionId }), {
    emit: () => {},
    requestApproval: async () => ({ allow: true }),
  });
  assert.equal(emulator.requests.at(-1)?.model, "new-model");
});

test("roles input: valid roles parse, bad ones say why", () => {
  assert.deepEqual(parseRoles({ main: [{ provider: "openai", model: " gpt-x ", thinking: "high" }], approval: null }), {
    main: [{ provider: "openai", model: "gpt-x", thinking: "high" }],
  });
  assert.match(String(parseRoles({ main: [{ provider: "nope", model: "x" }] })), /unknown provider/);
  assert.match(String(parseRoles({ approval: { provider: "openai", model: "x", thinking: "max" } })), /thinking/);
  assert.match(String(parseRoles([])), /object/);
});

/** Records the run requests a bot's provider gets. */
class Capture implements AgentProvider {
  readonly id = "ollama" as const;
  readonly seen: RunRequest[] = [];
  async run(req: RunRequest): Promise<RunOutcome> {
    this.seen.push(req);
    return { status: "finished" };
  }
}

test("roles routes: account roles and a bot's roles merge into runs, with a routine's on top", async () => {
  const dataDir = tempDir();
  const capture = new Capture();
  const providers = new Map<"ollama", AgentProvider>([["ollama", capture]]);
  const bots = new BotRegistry(dataDir, [
    { id: "nova", name: "Nova", provider: "ollama", avatar: { shape: "star", color: "violet" } },
  ]);
  const store = new TranscriptStore(dataDir);
  const gateway = new Gateway(bots, store, providers, new LocalFolderComputers(dataDir));
  const modelRoles = new RolesStore(dataDir);
  gateway.useModelRoles(modelRoles);
  const routines = new RoutineStore(dataDir, new MemorySecretStore());
  gateway.useRoutines(routines);
  const server = createHttpServer({
    gateway,
    bots,
    store,
    providers,
    credentials: new Credentials(new MemoryKeyStore(), {}),
    modelRoles,
    routines,
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(url + path, {
      method,
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };
  try {
    assert.deepEqual((await call("GET", "/models/roles")).json, { roles: {}, approvals: "ask" });
    const put = await call("PUT", "/models/roles", {
      roles: { main: [{ provider: "openai", model: "a" }], approval: { provider: "openai", model: "judge" } },
      approvals: "automatic",
    });
    assert.equal(put.status, 200);
    assert.equal((await call("PUT", "/models/roles", { approvals: "sometimes" })).status, 400);
    assert.equal((await call("PUT", "/models/roles", { roles: { main: "x" } })).status, 400);

    const patched = await call("PATCH", "/bots/nova", {
      roles: { main: [{ provider: "ollama", model: "b" }] },
      approvals: "ask",
    });
    assert.equal(patched.status, 200);
    assert.equal((await call("PATCH", "/bots/nova", { approvals: "maybe" })).status, 400);

    const { done } = await gateway.sendMessage("nova", "hi");
    await done;
    assert.deepEqual(capture.seen.at(-1)?.roles, {
      main: [{ provider: "ollama", model: "b" }],
      approval: { provider: "openai", model: "judge" },
    });
    assert.equal(capture.seen.at(-1)?.approvals, "ask", "the bot's mode wins over the account's");

    const routine = routines.create("nova", { name: "Daily", prompt: "check", schedule: "0 9 * * *" });
    const r = await call("PATCH", `/bots/nova/routines/${routine.id}`, {
      roles: { main: [{ provider: "lmstudio", model: "c" }] },
    });
    assert.equal(r.status, 200);
    const updated = routines.get(routine.id);
    assert.ok(updated);
    await gateway.runRoutine(updated, "manual").done;
    assert.deepEqual(capture.seen.at(-1)?.roles?.main, [{ provider: "lmstudio", model: "c" }]);

    assert.equal((await call("PATCH", "/bots/nova", { roles: null, approvals: null })).status, 200);
    await (await gateway.sendMessage("nova", "again")).done;
    assert.deepEqual(capture.seen.at(-1)?.roles?.main, [{ provider: "openai", model: "a" }], "back to the account's");
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
