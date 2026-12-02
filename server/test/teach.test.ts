// Tests for teaching a task (#261): which model sees the frames, drafting steps on the model emulator, and saving.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { runCall } from "../../packages/client/src/calls.ts";
import { GatewayClient } from "../../packages/client/src/gateway-client.ts";
import { BotRegistry } from "../src/bots.ts";
import { LocalFolderComputers } from "../src/computer.ts";
import { Gateway } from "../src/gateway.ts";
import { createHttpServer } from "../src/http.ts";
import { Credentials, MemoryKeyStore } from "../src/keys.ts";
import type { PresetDirectory } from "../src/providers/pi-presets.ts";
import { SkillStore } from "../src/skills/store.ts";
import { checkDraft, draftSkill, parseDraft, slugName } from "../src/teach/draft.ts";
import { teachModel } from "../src/teach/model.ts";
import { parseRecording } from "../src/teach/routes.ts";
import { SkillExistsError, SkillRejectedError, stepsInstructions, storeSkillSaver } from "../src/teach/saver.ts";
import { TranscriptStore } from "../src/transcript.ts";
import type { AgentProvider, Bot, ModelConnection } from "../src/types.ts";
import type { EmulatorRequest, Turn } from "./emulators/model/script.ts";
import { ModelEmulator } from "./emulators/model/server.ts";

const dirs: string[] = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "smarty-teach-"));
  dirs.push(d);
  return d;
};

let behave: (req: EmulatorRequest) => Turn = () => ({ text: "unset" });
const seen: EmulatorRequest[] = [];
const emulator = new ModelEmulator((req) => {
  seen.push(req);
  return behave(req);
});
let root = "";
before(async () => {
  root = await emulator.start();
});
after(async () => {
  await emulator.stop();
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const bot: Bot = {
  id: "nova",
  name: "Nova",
  provider: "ollama",
  model: "llava",
  avatar: { shape: "star", color: "violet" },
};

/** A directory where "ollama" answers from the emulator, and "openai" knows gpt-3.5-turbo is text-only. */
const directory = (): PresetDirectory => {
  const local = (models: ModelConnection["models"] = []): ModelConnection => ({
    id: "local",
    kind: "openai-compatible",
    baseUrl: `${root}/v1`,
    models,
  });
  return new Map([
    ["ollama", async (model: string | undefined) => ({ connection: local(), model: model || "llava" })],
    [
      "lmstudio",
      async (model: string | undefined) => ({
        connection: local([{ id: "text-only", capabilities: { images: false, thinking: false, contextLimit: 8000 } }]),
        model: model || "text-only",
      }),
    ],
  ]);
};

/** The last teach request's signal and the test server's address, for the cancelling test. */
let lastSignal: AbortSignal | undefined;
let lastUrl = "";

const FRAME = Buffer.from("not really a jpeg").toString("base64");
const ANSWER = JSON.stringify({
  name: "Send the Weekly Report",
  description: "Exports the sales sheet and emails it to the team.",
  steps: ["Open the Sales sheet", "Choose File › Download › PDF", "Attach the PDF to a new email to the team"],
});

test("teachModel: the computer-use role first, then main, then the bot's own model", async () => {
  const signal = AbortSignal.timeout(5000);
  const own = await teachModel(bot, {}, directory(), signal);
  assert.equal(typeof own === "string" ? own : own.label, "llava");
  const main = await teachModel(bot, { main: [{ provider: "ollama", model: "main-one" }] }, directory(), signal);
  assert.equal(typeof main === "string" ? main : main.label, "main-one");
  const cu = await teachModel(
    bot,
    { main: [{ provider: "ollama", model: "main-one" }], computerUse: [{ provider: "ollama", model: "eyes" }] },
    directory(),
    signal,
  );
  assert.equal(typeof cu === "string" ? cu : cu.label, "eyes");
  assert.ok(typeof cu !== "string" && cu.model.input.includes("image"), "an undescribed model is given the frames");
});

test("teachModel: a text-only model or a CLI bot gets a reason instead", async () => {
  const signal = AbortSignal.timeout(5000);
  const text = await teachModel(bot, { computerUse: [{ provider: "lmstudio", model: "" }] }, directory(), signal);
  assert.match(String(text), /can't see images/);
  const cli = await teachModel({ ...bot, provider: "claude" }, {}, directory(), signal);
  assert.match(String(cli), /Settings › Models/);
});

test("parseDraft and checkDraft: a usable draft, or a plain reason", () => {
  const draft = parseDraft(`Here you go:\n${ANSWER}`);
  assert.deepEqual(draft, {
    name: "send-the-weekly-report",
    description: "Exports the sales sheet and emails it to the team.",
    steps: ["Open the Sales sheet", "Choose File › Download › PDF", "Attach the PDF to a new email to the team"],
  });
  assert.equal(parseDraft("no json"), "The model didn't answer with steps.");
  assert.equal(parseDraft("{not json}"), "The model's answer couldn't be read as steps.");
  assert.equal(checkDraft({ name: "!!", description: "x", steps: ["a"] }), "Give the skill a name.");
  assert.equal(checkDraft({ name: "a", description: "x", steps: [" "] }), "A skill needs at least one step.");
  assert.match(String(checkDraft({ name: "a", description: "x".repeat(301), steps: ["a"] })), /300 characters/);
  assert.match(String(checkDraft({ name: "a", description: "x", steps: Array(31).fill("s") })), /30 steps/);
  assert.equal(slugName("Résumé  — Upload!"), "resume-upload");
  assert.equal(slugName("NUL"), "nul-skill", "a Windows device name can't be a folder");
  assert.equal(slugName("com1"), "com1-skill");
});

test("parseRecording: frames, type, length and note are checked", () => {
  assert.deepEqual(parseRecording({ frames: [FRAME], mimeType: "image/jpeg", seconds: 3, note: "  hi " }), {
    frames: [FRAME],
    mimeType: "image/jpeg",
    seconds: 3,
    note: "hi",
  });
  assert.match(String(parseRecording({ frames: [], mimeType: "image/jpeg", seconds: 1 })), /1 to 16/);
  assert.match(String(parseRecording({ frames: Array(17).fill(FRAME), mimeType: "image/jpeg", seconds: 1 })), /16/);
  assert.match(String(parseRecording({ frames: ["<svg>"], mimeType: "image/jpeg", seconds: 1 })), /base64/);
  assert.match(String(parseRecording({ frames: [FRAME], mimeType: "image/gif", seconds: 1 })), /mimeType/);
  assert.match(String(parseRecording({ frames: [FRAME], mimeType: "image/png", seconds: -1 })), /seconds/);
});

test("saver: into the skills store, steps as numbered instructions; a taken name or a secret is refused", async () => {
  const store = new SkillStore(tempDir());
  const saver = storeSkillSaver(store, () => ({ API_TOKEN: "sk-very-secret-value" }));
  const skill = { name: "weekly-report", description: 'Sends "the" report', steps: ["One", "Two\nlines"] };
  assert.equal(stepsInstructions(skill.steps), "1. One\n2. Two lines");
  assert.deepEqual(await saver.save(skill, "nova"), { name: "weekly-report" });
  const saved = store.get("weekly-report");
  assert.equal(saved?.description, 'Sends "the" report');
  assert.match(saved?.instructions ?? "", /1\. One\n2\. Two lines/);
  await assert.rejects(saver.save(skill, "nova"), SkillExistsError);
  await assert.rejects(
    saver.save({ ...skill, name: "leaky", steps: ["Paste sk-very-secret-value into the box"] }, "nova"),
    SkillRejectedError,
  );
  assert.equal(store.get("leaky"), undefined);
});

async function withServer(
  fn: (
    call: (m: string, p: string, b?: unknown) => Promise<{ status: number; json: Record<string, unknown> }>,
    dataDir: string,
  ) => Promise<void>,
) {
  const dataDir = tempDir();
  const providers = new Map<"ollama", AgentProvider>();
  const bots = new BotRegistry(dataDir, [bot]);
  const store = new TranscriptStore(dataDir);
  const gateway = new Gateway(bots, store, providers, new LocalFolderComputers(dataDir));
  const dir = directory();
  const server = createHttpServer({
    gateway,
    bots,
    store,
    providers,
    credentials: new Credentials(new MemoryKeyStore(), {}),
    teach: {
      model: (b, signal) => {
        lastSignal = signal;
        return teachModel(b, b.roles ?? {}, dir, signal);
      },
      saver: storeSkillSaver(new SkillStore(dataDir), () => ({})),
    },
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  lastUrl = url;
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(url + path, {
      method,
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };
  try {
    await fn(call, dataDir);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
}

test("teach info names the model that will see the frames", async () => {
  await withServer(async (call) => {
    assert.deepEqual((await call("GET", "/bots/nova/teach")).json, { model: "llava" });
    assert.equal((await call("GET", "/bots/nobody/teach")).status, 404);
    await call("PATCH", "/bots/nova", { roles: { computerUse: [{ provider: "lmstudio", model: "text-only" }] } });
    const none = (await call("GET", "/bots/nova/teach")).json;
    assert.equal(none.model, null);
    assert.match(String(none.reason), /can't see images/);
  });
});

test("draft sends the frames to the computer-use model and returns a draft skill", async () => {
  behave = () => ({ text: ANSWER });
  seen.length = 0;
  await withServer(async (call) => {
    const r = await call("POST", "/bots/nova/teach/draft", {
      frames: [FRAME, FRAME, FRAME],
      mimeType: "image/jpeg",
      seconds: 42,
      note: "my weekly report",
    });
    assert.equal(r.status, 200);
    assert.equal(r.json.model, "llava");
    assert.equal((r.json.draft as { name: string }).name, "send-the-weekly-report");
    const req = seen.at(-1);
    assert.ok(req);
    assert.equal(req.model, "llava");
    assert.equal(req.messages[0]?.images, 3);
    assert.match(req.messages[0]?.text ?? "", /42-second recording/);
    assert.match(req.messages[0]?.text ?? "", /my weekly report/);
    assert.match(req.system, /reusable skill/);

    assert.equal((await call("POST", "/bots/nova/teach/draft", { frames: [] })).status, 400);
    assert.equal((await call("POST", "/bots/nobody/teach/draft", {})).status, 404);
  });
});

test("draft: a model that fails or answers badly gives 502 with a plain message", async () => {
  await withServer(async (call) => {
    const body = { frames: [FRAME], mimeType: "image/jpeg", seconds: 1 };
    behave = () => ({ text: "I couldn't tell what happened." });
    const unreadable = await call("POST", "/bots/nova/teach/draft", body);
    assert.equal(unreadable.status, 502);
    assert.equal(unreadable.json.error, "The model didn't answer with steps.");
    behave = () => ({ error: { status: 400, message: "bad request" } });
    assert.equal((await call("POST", "/bots/nova/teach/draft", body)).status, 502);
  });
});

test("save writes the reviewed skill; the same name again is 409", async () => {
  await withServer(async (call, dataDir) => {
    const skill = { name: "Weekly report", description: "Sends it.", steps: ["Open it", "Send it"] };
    const saved = await call("POST", "/bots/nova/teach/save", skill);
    assert.equal(saved.status, 201);
    assert.deepEqual(saved.json, { name: "weekly-report" });
    assert.match(readFileSync(join(dataDir, "skills", "weekly-report", "SKILL.md"), "utf8"), /2\. Send it/);
    assert.equal((await call("POST", "/bots/nova/teach/save", skill)).status, 409);
    assert.equal((await call("POST", "/bots/nova/teach/save", { name: "x" })).status, 400);
  });
});

test("an aborted draft stops the model call", async () => {
  const ready = await teachModel(bot, {}, directory(), AbortSignal.timeout(5000));
  assert.ok(typeof ready !== "string");
  behave = () => ({ text: ANSWER, delayMs: 500 });
  const controller = new AbortController();
  const pending = draftSkill(ready, { frames: [FRAME], mimeType: "image/jpeg", seconds: 1 }, controller.signal);
  setTimeout(() => controller.abort(), 50);
  await assert.rejects(pending, /Stopped|abort/i);
});

test("a client that goes away stops the draft's model call", async () => {
  behave = () => ({ text: ANSWER, delayMs: 2000 });
  await withServer(async () => {
    const client = new GatewayClient({ baseUrl: lastUrl.replace(/\/api\/v1$/, "") });
    const controller = new AbortController();
    const pending = runCall(
      client,
      "teachDraft",
      ["nova", [new Uint8Array([1, 2])], "image/jpeg", 1],
      controller.signal,
    );
    for (let i = 0; i < 100 && !lastSignal; i++) await new Promise((r) => setTimeout(r, 10));
    controller.abort();
    await assert.rejects(pending);
    const signal = lastSignal;
    assert.ok(signal);
    for (let i = 0; i < 100 && !signal.aborted; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(signal.aborted, true, "the gateway's request signal fired");
  });
});
