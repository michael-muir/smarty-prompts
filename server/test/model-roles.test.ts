// Tests for model roles (#165): fallbacks, the approval model, the computer-use hand-off and role settings.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AgentMessage } from "@mariozechner/pi-agent-core";
import { mergeRoles, parseVerdict } from "../src/agent/roles.ts";
import { SessionStore } from "../src/agent/sessions.ts";
import { Credentials, MemoryKeyStore } from "../src/keys.ts";
import { defaultProviders } from "../src/providers/index.ts";
import { ENTER_COMPUTER_MODE, PiProvider } from "../src/providers/pi.ts";
import type { Tool } from "../src/tools/index.ts";
import type { ApprovalRequest, ModelRoles, ProviderEvent, RunRequest } from "../src/types.ts";
import type { EmulatorRequest, Turn } from "./emulators/model/script.ts";
import { ModelEmulator } from "./emulators/model/server.ts";

const dirs: string[] = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "smarty-roles-"));
  dirs.push(d);
  return d;
};

/** Each model name is a behavior, so one emulator plays every model. */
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

const env = () => ({ OLLAMA_BASE_URL: `${root}/v1`, LMSTUDIO_BASE_URL: `${root}/v1` });

async function run(extra: Partial<RunRequest>, approve = true) {
  const dataDir = tempDir();
  const providers = defaultProviders(dataDir, new Credentials(new MemoryKeyStore(), env()), env());
  const provider = providers.get("ollama");
  assert.ok(provider);
  const events: ProviderEvent[] = [];
  const asked: ApprovalRequest[] = [];
  const outcome = await provider.run(
    {
      botId: "b",
      botName: "B",
      prompt: "go",
      workspaceDir: tempDir(),
      instructions: "",
      signal: new AbortController().signal,
      ...extra,
    },
    {
      emit: (e) => events.push(e),
      requestApproval: async (r) => {
        asked.push(r);
        return approve ? { allow: true } : { allow: false, reason: "no" };
      },
    },
  );
  const text = events.flatMap((e) => (e.type === "text" ? [e.text] : [])).join("");
  const notices = events.flatMap((e) => (e.type === "notice" ? [e.text] : []));
  return { outcome, text, notices, asked };
}

const roles = (main: string[], extra: Partial<ModelRoles> = {}): Partial<ModelRoles> => ({
  main: main.map((m, i) => ({ provider: i % 2 ? "lmstudio" : "ollama", model: m })),
  ...extra,
});

test("roles: a retryable failure falls back to the next main model and the transcript notes it", async () => {
  behave = (req) =>
    req.model === "busy" ? { error: { status: 429, message: "Slow down." } } : { text: `Answered by ${req.model}.` };
  const r = await run({ roles: roles(["busy", "spare"]) });
  assert.equal(r.outcome.status, "finished");
  assert.equal(r.text, "Answered by spare.");
  assert.deepEqual(r.notices, ["busy couldn't answer, so spare took over."]);
});

test("roles: a server error and a dropped connection fall back too; a bad request doesn't", async () => {
  behave = (req) =>
    req.model === "broken"
      ? { error: { status: 503, message: "Unavailable." } }
      : req.model === "dropped"
        ? { text: "never", cutAfter: 0 }
        : req.model === "invalid"
          ? { error: { status: 400, message: "Bad input." } }
          : { text: "ok" };
  assert.equal((await run({ roles: roles(["broken", "spare"]) })).text, "ok");
  assert.equal((await run({ roles: roles(["dropped", "spare"]) })).text, "ok");
  const bad = await run({ roles: roles(["invalid", "spare"]) });
  assert.equal(bad.outcome.status, "failed");
  assert.match(bad.outcome.error ?? "", /Bad input/);
  assert.deepEqual(bad.notices, []);
});

test("roles: with automatic approvals, the approval model can allow a call without a card", async () => {
  const secret = "sk-very-secret";
  let judged = "";
  behave = (req) => {
    if (req.model === "judge-yes" || req.model === "judge-junk") {
      judged = req.messages[0]?.text ?? "";
      return { text: req.model === "judge-yes" ? '{"decision":"allow","reason":"safe"}' : "sure thing" };
    }
    return req.messages.at(-1)?.role === "tool"
      ? { text: "Written." }
      : { toolCalls: [{ id: "w1", name: "write_file", args: { path: "a.txt", content: secret } }] };
  };
  const yes = await run({
    roles: roles(["worker"], { approval: { provider: "lmstudio", model: "judge-yes" } }),
    approvals: "automatic",
    secrets: () => ({ TOKEN: secret }),
  });
  assert.equal(yes.outcome.status, "finished");
  assert.equal(yes.asked.length, 0, "no card: the approval model allowed it");
  assert.ok(judged.includes("write_file"));
  assert.ok(!judged.includes(secret), "the approval model never sees a secret value");

  const junk = await run({
    roles: roles(["worker"], { approval: { provider: "lmstudio", model: "judge-junk" } }),
    approvals: "automatic",
  });
  assert.equal(junk.asked.length, 1, "an unclear answer falls back to the user's card");

  const manual = await run({ roles: roles(["worker"], { approval: { provider: "lmstudio", model: "judge-yes" } }) });
  assert.equal(manual.asked.length, 1, "approvals that aren't automatic always ask");
});

test("roles: a main model without images hands screen work to the computer-use model", async () => {
  let clicked = 0;
  const clickTool: Tool = {
    spec: { name: "click", description: "Click", inputSchema: { type: "object", properties: {} } },
    approval: "none",
    screen: true,
    summarize: () => "Clicking",
    run: async () => {
      clicked += 1;
      return { ok: true, output: "clicked" };
    },
  };
  const offered: string[][] = [];
  behave = (req) => {
    offered.push([req.model, ...req.tools]);
    const answered = req.messages.at(-1)?.role === "tool";
    if (req.model === "seer") return answered ? { text: "Clicked OK." } : { toolCalls: [{ name: "click", args: {} }] };
    return answered
      ? { text: "All done." }
      : { toolCalls: [{ id: "h1", name: ENTER_COMPUTER_MODE, args: { goal: "Click OK" } }] };
  };
  const target = (model: string, images: boolean) => ({
    connection: {
      id: "e",
      kind: "openai-compatible" as const,
      baseUrl: `${root}/v1`,
      models: [{ id: model, capabilities: { images, thinking: false, contextLimit: 32000 } }],
    },
    model,
  });
  const p = new PiProvider({
    id: "ollama",
    sessions: new SessionStore<AgentMessage>(tempDir(), "pi-sessions"),
    target: () => ({ ...target("blind", false), computerUse: target("seer", true) }),
    tools: [clickTool],
    maxRetries: 0,
  });
  const events: ProviderEvent[] = [];
  const outcome = await p.run(
    {
      botId: "b",
      botName: "B",
      prompt: "go",
      workspaceDir: tempDir(),
      instructions: "",
      signal: new AbortController().signal,
    },
    { emit: (e) => events.push(e), requestApproval: async () => ({ allow: true }) },
  );
  assert.equal(outcome.status, "finished");
  assert.equal(clicked, 1);
  assert.deepEqual(offered[0], ["blind", ENTER_COMPUTER_MODE], "the main model gets the hand-off, not the screen tool");
  assert.deepEqual(offered[1], ["seer", "click"]);
  const handOffResult = emulator.requests.at(-1)?.messages.find((m) => m.role === "tool");
  assert.match(handOffResult?.text ?? "", /Clicked OK/);
});

test("roles: settings merge field by field, and the judge only allows an explicit allow", () => {
  const account: Partial<ModelRoles> = {
    main: [{ provider: "openai", model: "a" }],
    approval: { provider: "openai", model: "j" },
  };
  const bot: Partial<ModelRoles> = { main: [{ provider: "ollama", model: "b" }] };
  assert.deepEqual(mergeRoles(account, bot, undefined), { main: bot.main, approval: account.approval });
  assert.equal(parseVerdict('Sure: {"decision":"allow"}'), "allow");
  assert.equal(parseVerdict('{"decision":"deny"}'), "ask");
  assert.equal(parseVerdict("yes"), "ask");
});
