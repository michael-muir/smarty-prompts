// Screen and browser tools in runs (#167, #169): offered when the run has a computer, behind the approval policy,
// and the screenshot handed to a model that can read images.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AgentMessage } from "@mariozechner/pi-agent-core";
import { offeredTools } from "../src/agent/loop.ts";
import { SessionStore } from "../src/agent/sessions.ts";
import { PiProvider } from "../src/providers/pi.ts";
import type { RunCallbacks, RunComputer, RunRequest, ScreenAction } from "../src/types.ts";
import { ModelEmulator } from "./emulators/model/server.ts";

const dirs: string[] = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "smarty-computer-"));
  dirs.push(d);
  return d;
};

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const acted: ScreenAction[][] = [];
const computer: RunComputer = {
  screen: {
    screenshot: async () => new Uint8Array(PNG),
    act: async (actions) => {
      acted.push([...actions]);
    },
  },
  browser: {
    navigate: async (url) => ({ url, title: "Page" }),
    snapshot: async () => ({ url: "https://example.com", title: "Page", text: "Hello", elements: [] }),
    act: async () => ({ url: "https://example.com", title: "Page" }),
  },
};

const emulator = new ModelEmulator((req) =>
  req.messages.at(-1)?.role === "tool"
    ? { text: "Seen." }
    : { toolCalls: [{ id: "s1", name: "screenshot", args: {} }] },
);
let root = "";
before(async () => {
  root = await emulator.start();
});
after(async () => {
  await emulator.stop();
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const request = (extra: Partial<RunRequest> = {}): RunRequest => ({
  botId: "b",
  botName: "B",
  prompt: "look",
  workspaceDir: tempDir(),
  instructions: "",
  signal: new AbortController().signal,
  ...extra,
});
const callbacks: RunCallbacks = { emit: () => {}, requestApproval: async () => ({ allow: true }) };

test("computer tools: offered with a computer, not without", () => {
  const names = (req: RunRequest) => offeredTools([], req, callbacks).map((t) => t.spec.name);
  assert.deepEqual(names(request({ computer })), [
    "screenshot",
    "screen_actions",
    "browser_navigate",
    "browser_snapshot",
    "browser_act",
  ]);
  assert.deepEqual(names(request()), []);
});

test("computer tools: screen_actions and browser_navigate ask, screenshot and snapshot don't", () => {
  const approval = Object.fromEntries(
    offeredTools([], request({ computer }), callbacks).map((t) => [t.spec.name, t.approval]),
  );
  assert.deepEqual(approval, {
    screenshot: "none",
    screen_actions: "ask",
    browser_navigate: "ask",
    browser_snapshot: "none",
    browser_act: "ask",
  });
});

for (const images of [true, false]) {
  test(`computer tools: Pi sends the screenshot ${images ? "as an image part" : "as text only"} (${images ? "reads images" : "no images"})`, async () => {
    const p = new PiProvider({
      id: "claude",
      sessions: new SessionStore<AgentMessage>(tempDir(), "pi-sessions"),
      target: () => ({
        connection: {
          id: "e",
          kind: "anthropic",
          baseUrl: root,
          models: [{ id: "m", capabilities: { images, thinking: false, contextLimit: 100_000 } }],
        },
        model: "m",
        apiKey: "k",
      }),
      tools: [],
      maxRetries: 0,
    });
    const outcome = await p.run(request({ computer }), callbacks);
    assert.equal(outcome.status, "finished");
    const last = emulator.requests.at(-1);
    const shown = (last?.messages ?? []).reduce((n, m) => n + m.images, 0);
    assert.equal(shown, images ? 1 : 0);
    assert.match(last?.messages.find((m) => m.role === "tool")?.text ?? "", /Saved the screen to \.screen\//);
  });
}
