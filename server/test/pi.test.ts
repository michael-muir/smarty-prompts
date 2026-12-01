// Tests for the Pi provider and model connections, against the model emulator (offline, no keys).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AgentMessage } from "@mariozechner/pi-agent-core";
import { capabilitiesOf, discoverModels, parseConnection, toPiModel } from "../src/agent/connections.ts";
import { SessionStore } from "../src/agent/sessions.ts";
import { PiProvider } from "../src/providers/pi.ts";
import type { Tool } from "../src/tools/index.ts";
import type { ConnectionKind, ModelConnection, ProviderEvent, RunRequest } from "../src/types.ts";
import { type ContractScenario, describeProviderContract } from "./contract/provider-contract.ts";
import type { EmulatorRequest, Script, Turn } from "./emulators/model/script.ts";
import { ModelEmulator } from "./emulators/model/server.ts";

const dirs: string[] = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "smarty-pi-"));
  dirs.push(d);
  return d;
};

const doThing: Tool = {
  spec: { name: "do_thing", description: "Does a thing", inputSchema: { type: "object", properties: {} } },
  approval: "ask",
  summarize: () => "Doing the thing",
  run: async () => ({ ok: true, output: "thing done with sk-secret-123" }),
};

const KINDS: ConnectionKind[] = ["openai", "anthropic", "google"];
/** Each kind's base URL on the emulator, the way Pi expects it (with or without the API version). */
const baseFor = (kind: ConnectionKind, root: string) =>
  kind === "anthropic" ? root : kind === "google" ? `${root}/v1beta` : `${root}/v1`;

/** The contract scenario rides on the model name, so one emulator serves the whole suite. */
const contractScript: Script = (req: EmulatorRequest): Turn => {
  switch (req.model as ContractScenario) {
    case "reply":
      return { text: "Hello from the emulator." };
    case "slow":
      return { text: "This answer streams slowly on purpose, word by word.", delayMs: 200 };
    case "fail":
      return { error: { status: 400, message: "Scripted failure." } };
    case "tool":
      return req.messages.at(-1)?.role === "tool"
        ? { text: "Done." }
        : { toolCalls: [{ id: "call_1", name: "do_thing", args: {} }] };
    default:
      return { error: { status: 404, message: `No scenario ${req.model}` } };
  }
};

const emulator = new ModelEmulator(contractScript);
let root = "";
before(async () => {
  root = await emulator.start();
});
after(async () => {
  await emulator.stop();
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const connection = (kind: ConnectionKind, extra: Partial<ModelConnection> = {}): ModelConnection => ({
  id: `emu-${kind}`,
  kind,
  baseUrl: baseFor(kind, root),
  keyRef: `emu-${kind}`,
  models: [],
  ...extra,
});

const provider = (kind: ConnectionKind, model: string, extra: Partial<ModelConnection> = {}, tools = [doThing]) =>
  new PiProvider({
    id: kind === "google" ? "gemini" : kind === "anthropic" ? "claude" : "openai",
    sessions: new SessionStore<AgentMessage>(tempDir(), "pi-sessions"),
    target: () => ({ connection: connection(kind, extra), model, apiKey: "test-key" }),
    tools,
    maxRetries: 0,
  });

for (const kind of KINDS) {
  describeProviderContract(`pi (${kind})`, { create: (scenario) => provider(kind, scenario) });
}

function request(prompt: string, extra: Partial<RunRequest> = {}): RunRequest {
  return {
    botId: "b",
    botName: "B",
    prompt,
    workspaceDir: tempDir(),
    instructions: "You are B.",
    signal: new AbortController().signal,
    ...extra,
  };
}

async function run(p: PiProvider, req: RunRequest) {
  const events: ProviderEvent[] = [];
  const outcome = await p.run(req, {
    emit: (e) => events.push(e),
    requestApproval: async () => ({ allow: true }),
  });
  return { outcome, events };
}

test("pi: a tool result reaches the model without the bot's secrets, and the history carries over", async () => {
  const emu = new ModelEmulator([
    { toolCalls: [{ id: "call_1", name: "do_thing", args: {} }] },
    { text: "Done." },
    { text: "Again." },
  ]);
  const base = await emu.start();
  try {
    const p = new PiProvider({
      id: "openai",
      sessions: new SessionStore<AgentMessage>(tempDir(), "pi-sessions"),
      target: () => ({
        connection: { id: "e", kind: "openai", baseUrl: `${base}/v1`, models: [] },
        model: "m",
        apiKey: "k",
      }),
      tools: [doThing],
      maxRetries: 0,
    });
    const secrets = () => ({ TOKEN: "sk-secret-123" });
    const first = await run(p, request("do it", { secrets }));
    assert.equal(first.outcome.status, "finished");
    const toolMsg = emu.requests[1]?.messages.find((m) => m.role === "tool");
    assert.ok(toolMsg);
    assert.ok(!toolMsg.text.includes("sk-secret-123"), "the secret is redacted");
    assert.equal(emu.requests[0]?.system.includes("You are B."), true);

    const second = await run(p, request("once more", { sessionId: first.outcome.sessionId }));
    assert.equal(second.outcome.status, "finished");
    const roles = emu.requests[2]?.messages.map((m) => m.role);
    assert.deepEqual(roles, ["user", "assistant", "tool", "assistant", "user"], "the earlier turn is in the history");
    const checkpoint = first.events.findLast((e) => e.type === "checkpoint");
    assert.ok(checkpoint && checkpoint.type === "checkpoint");

    // Going back to the first checkpoint starts a new session with that history only.
    emu.setScript([{ text: "Forked." }]);
    const fork = await run(p, request("fork", { sessionId: first.outcome.sessionId, resumeAt: checkpoint.at }));
    assert.equal(fork.outcome.status, "finished");
    assert.notEqual(fork.outcome.sessionId, first.outcome.sessionId);
    assert.equal(emu.requests[3]?.messages.length, 5);
  } finally {
    await emu.stop();
  }
});

test("pi: an API error fails the run with the API's message and no key", async () => {
  const emu = new ModelEmulator([{ error: { status: 429, message: "Slow down." } }]);
  const base = await emu.start();
  try {
    const p = new PiProvider({
      id: "claude",
      sessions: new SessionStore<AgentMessage>(tempDir(), "pi-sessions"),
      target: () => ({
        connection: { id: "e", kind: "anthropic", baseUrl: base, models: [] },
        model: "m",
        apiKey: "sk-key-xyz",
      }),
      tools: [],
      maxRetries: 0,
    });
    const r = await run(p, request("hi"));
    assert.equal(r.outcome.status, "failed");
    assert.match(r.outcome.error ?? "", /Slow down/);
    assert.ok(!(r.outcome.error ?? "").includes("sk-key-xyz"));
  } finally {
    await emu.stop();
  }
});

test("pi: a run without a usable connection fails with the reason", async () => {
  const p = new PiProvider({
    id: "openai",
    sessions: new SessionStore<AgentMessage>(tempDir(), "pi-sessions"),
    target: () => "Add a key for this connection in Settings.",
  });
  const r = await run(p, request("hi"));
  assert.equal(r.outcome.status, "failed");
  assert.equal(r.outcome.error, "Add a key for this connection in Settings.");
});

test("pi: usage is reported per model call", async () => {
  const emu = new ModelEmulator([{ text: "Hi.", usage: { input: 12, output: 3 } }]);
  const base = await emu.start();
  try {
    const p = new PiProvider({
      id: "gemini",
      sessions: new SessionStore<AgentMessage>(tempDir(), "pi-sessions"),
      target: () => ({
        connection: { id: "e", kind: "google", baseUrl: `${base}/v1beta`, models: [] },
        model: "m",
        apiKey: "k",
      }),
      tools: [],
      maxRetries: 0,
    });
    const r = await run(p, request("hi"));
    const usage = r.events.filter((e) => e.type === "usage");
    assert.equal(usage.length, 1);
    assert.deepEqual(usage[0], { type: "usage", inputTokens: 12, outputTokens: 3 });
  } finally {
    await emu.stop();
  }
});

// ---------- connections ----------

test("connections: capabilities come from the connection, then Pi's catalog, then defaults", () => {
  const conn: ModelConnection = {
    id: "c",
    kind: "openai-compatible",
    baseUrl: "http://127.0.0.1:1234/v1",
    models: [{ id: "llava", capabilities: { images: true, thinking: false, contextLimit: 4096 } }],
  };
  assert.deepEqual(capabilitiesOf(conn, "llava"), { images: true, thinking: false, contextLimit: 4096 });
  assert.deepEqual(capabilitiesOf(conn, "other"), { images: false, thinking: false, contextLimit: 128_000 });
  const anthropic: ModelConnection = { id: "a", kind: "anthropic", models: [] };
  const known = capabilitiesOf(anthropic, "claude-sonnet-4-5");
  assert.equal(known.images, true, "Pi's catalog knows this model takes images");

  const model = toPiModel(conn, "llava");
  assert.equal(model.api, "openai-completions");
  assert.equal(model.baseUrl, "http://127.0.0.1:1234/v1");
  assert.deepEqual(model.input, ["text", "image"]);
  assert.equal(model.contextWindow, 4096);
  assert.equal(toPiModel(anthropic, "x").baseUrl, "https://api.anthropic.com");
  assert.throws(() => toPiModel({ id: "z", kind: "openai-compatible", models: [] }, "m"), /server address/);
});

test("connections: models are discovered from each kind's list endpoint", async () => {
  const emu = new ModelEmulator([], { models: ["alpha", "beta"] });
  const base = await emu.start();
  try {
    for (const kind of KINDS) {
      const models = await discoverModels(
        { id: "c", kind, baseUrl: baseFor(kind, base), models: [] },
        "key",
        new AbortController().signal,
      );
      assert.deepEqual(
        models.map((m) => m.id),
        ["alpha", "beta"],
        kind,
      );
      assert.deepEqual(models[0]?.capabilities, { images: false, thinking: false, contextLimit: 128_000 });
    }
  } finally {
    await emu.stop();
  }
});

test("connections: parseConnection accepts a good connection and explains a bad one", () => {
  const ok = parseConnection({
    id: "ollama",
    kind: "openai-compatible",
    baseUrl: "http://127.0.0.1:11434/v1",
    models: [{ id: "qwen", capabilities: { images: true, contextLimit: 32000 } }],
  });
  assert.deepEqual(ok, {
    id: "ollama",
    kind: "openai-compatible",
    baseUrl: "http://127.0.0.1:11434/v1",
    models: [{ id: "qwen", capabilities: { images: true, thinking: false, contextLimit: 32000 } }],
  });
  assert.match(String(parseConnection({ id: "x", kind: "nope" })), /Unknown connection kind/);
  assert.match(String(parseConnection({ id: "x", kind: "openai-compatible" })), /server address/);
  assert.match(String(parseConnection({ id: "x", kind: "openai", baseUrl: "file:///etc" })), /http/);
  assert.match(String(parseConnection({ id: "bad id!", kind: "openai" })), /id/);
});

test("pi: a hosted connection without a key fails before calling the model", async () => {
  const p = new PiProvider({
    id: "claude",
    sessions: new SessionStore<AgentMessage>(tempDir(), "pi-sessions"),
    target: () => ({ connection: { id: "work", kind: "anthropic", baseUrl: root, models: [] }, model: "reply" }),
  });
  const before = emulator.requests.length;
  const r = await run(p, request("hi"));
  assert.equal(r.outcome.status, "failed");
  assert.equal(r.outcome.error, 'Add a key for the connection "work" in Settings.');
  assert.equal(emulator.requests.length, before);
});
