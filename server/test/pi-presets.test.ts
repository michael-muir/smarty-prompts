// Tests for API-model bots on Pi: the registry, model and key choice, and migrating saved conversations.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { ChatMessage } from "../src/agent/model.ts";
import { SessionStore } from "../src/agent/sessions.ts";
import { Credentials, MemoryKeyStore } from "../src/keys.ts";
import { defaultProviders } from "../src/providers/index.ts";
import { fromChatMessages } from "../src/providers/pi-presets.ts";
import type { ProviderEvent, ProviderId, RunRequest } from "../src/types.ts";
import { ModelEmulator } from "./emulators/model/server.ts";

const dirs: string[] = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "smarty-pipreset-"));
  dirs.push(d);
  return d;
};

const emulator = new ModelEmulator((req) => ({ text: `Hi from ${req.model}, ${req.messages.length} messages.` }), {
  models: ["local-first", "local-second"],
});
let root = "";
before(async () => {
  root = await emulator.start();
});
after(async () => {
  await emulator.stop();
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function registry(env: NodeJS.ProcessEnv, dataDir = tempDir()) {
  return { dataDir, providers: defaultProviders(dataDir, new Credentials(new MemoryKeyStore(), env), env) };
}

async function send(
  id: ProviderId,
  providers: ReturnType<typeof registry>["providers"],
  extra: Partial<RunRequest> = {},
) {
  const provider = providers.get(id);
  assert.ok(provider);
  const events: ProviderEvent[] = [];
  const outcome = await provider.run(
    {
      botId: "b",
      botName: "B",
      prompt: "hello",
      workspaceDir: tempDir(),
      instructions: "",
      signal: new AbortController().signal,
      ...extra,
    },
    { emit: (e) => events.push(e), requestApproval: async () => ({ allow: true }) },
  );
  const text = events.flatMap((e) => (e.type === "text" ? [e.text] : [])).join("");
  return { outcome, events, text };
}

test("pi presets: a local server runs on Pi with its first listed model", async () => {
  const { providers } = registry({ OLLAMA_BASE_URL: `${root}/v1` });
  const r = await send("ollama", providers);
  assert.equal(r.outcome.status, "finished");
  assert.equal(r.text, "Hi from local-first, 1 messages.");
  assert.equal(emulator.requests.at(-1)?.protocol, "openai");
  assert.equal(providers.get("ollama")?.info?.().local, true, "Settings info is unchanged");
});

test("pi presets: hosted presets need a key and a model, with the same messages as before", async () => {
  const { providers } = registry({ OPENAI_BASE_URL: `${root}/v1` });
  const noKey = await send("openai", providers);
  assert.equal(
    noKey.outcome.error,
    "Add an API key in Settings, or set OPENAI_API_KEY (or switch this bot to another provider).",
  );
  const withKey = registry({ OPENAI_BASE_URL: `${root}/v1`, OPENAI_API_KEY: "k" });
  assert.equal((await send("openai", withKey.providers)).outcome.error, "Choose a model for this bot.");
  const ok = await send("openai", withKey.providers, { model: "gpt-x" });
  assert.equal(ok.outcome.status, "finished");
  assert.equal(ok.text, "Hi from gpt-x, 1 messages.");
});

test("pi presets: Gemini runs on Pi over the Gemini API", async () => {
  const { providers } = registry({ GEMINI_BASE_URL: `${root}/v1beta`, GEMINI_API_KEY: "k" });
  const r = await send("gemini", providers, { model: "models/gemini-x" });
  assert.equal(r.outcome.status, "finished");
  assert.equal(emulator.requests.at(-1)?.protocol, "gemini");
  assert.equal(emulator.requests.at(-1)?.model, "gemini-x");
});

test("pi presets: a conversation saved by the built-in loop continues on Pi", async () => {
  const { providers, dataDir } = registry({ LMSTUDIO_BASE_URL: `${root}/v1` });
  const old: ChatMessage[] = [
    { role: "user", text: "write a.txt" },
    { role: "assistant", text: "", toolCalls: [{ id: "c1", name: "write_file", input: { path: "a.txt" } }] },
    { role: "tool", toolCallId: "c1", name: "write_file", output: "Wrote 1 bytes", isError: false },
    { role: "assistant", text: "Done.", toolCalls: [] },
  ];
  new SessionStore(dataDir).save("s-old", old);

  const r = await send("lmstudio", providers, { sessionId: "s-old" });
  assert.equal(r.outcome.status, "finished");
  assert.equal(r.outcome.sessionId, "s-old");
  const seen = emulator.requests.at(-1)?.messages ?? [];
  assert.deepEqual(
    seen.map((m) => m.role),
    ["user", "assistant", "tool", "assistant", "user"],
  );
  assert.equal(seen[1]?.toolCalls[0]?.name, "write_file");
  assert.ok(existsSync(join(dataDir, "pi-sessions", "s-old.json")), "converted once and saved");

  // An old checkpoint (a message count) still points at the same place.
  const fork = await send("lmstudio", providers, { sessionId: "s-old", resumeAt: "2" });
  assert.equal(fork.outcome.status, "finished");
  // The first two messages, Pi's stand-in result for the call cut off there, and the new prompt.
  assert.deepEqual(
    emulator.requests.at(-1)?.messages.map((m) => m.role),
    ["user", "assistant", "tool", "user"],
  );
});

test("pi presets: conversion keeps one message per message", () => {
  const converted = fromChatMessages([
    { role: "user", text: "hi" },
    {
      role: "assistant",
      text: "ok",
      toolCalls: [{ id: "c", name: "x", input: { a: 1 }, meta: { thoughtSignature: "s" } }],
    },
    { role: "tool", toolCallId: "c", name: "x", output: "out", isError: true },
  ]);
  assert.equal(converted.length, 3);
  assert.deepEqual(converted[1] && "content" in converted[1] ? converted[1].content : undefined, [
    { type: "text", text: "ok" },
    { type: "toolCall", id: "c", name: "x", arguments: { a: 1 } },
  ]);
  assert.ok(converted[2] && "role" in converted[2] && converted[2].role === "toolResult" && converted[2].isError);
});
