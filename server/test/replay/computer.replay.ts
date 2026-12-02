// Computer replay (#178, VR-6): a scripted agent (Pi on the model emulator) drives a real bot computer, the shared
// desktop image with Chromium, through the screen and browser tools, against a fixture site served inside the
// sandbox. The result is checked by screenshot and file state. Not part of `npm test`.
//
//   REPLAY_COMPUTER=1 npm run test:replay        (CONTAINER_CLI=<path> to pick the runtime)
//
// Without a container runtime it reports "not run". Artifacts go to REPLAY_ARTIFACTS (default test/replay/out/).
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AgentMessage } from "@mariozechner/pi-agent-core";
import { SessionStore } from "../../src/agent/sessions.ts";
import { ContainerComputers, DEFAULT_IMAGE_DIR } from "../../src/container/computers.ts";
import { ContainerCli } from "../../src/container/runtime.ts";
import { PiProvider } from "../../src/providers/pi.ts";
import { ControlLeases, SCREEN, SharedDesktop } from "../../src/sandbox/desktop.ts";
import { DockerSandboxProvider } from "../../src/sandbox/docker.ts";
import type { SandboxHandle } from "../../src/sandbox/types.ts";
import { defaultTools } from "../../src/tools/index.ts";
import type { ProviderEvent, RunComputer } from "../../src/types.ts";
import type { EmulatorRequest, Turn } from "../emulators/model/script.ts";
import { ModelEmulator } from "../emulators/model/server.ts";

const skip = process.env.REPLAY_COMPUTER !== "1" && "not run: only with REPLAY_COMPUTER=1";
const SITE = "http://127.0.0.1:8765/";
const NAME = "Ada Lovelace";
const ARTIFACTS = process.env.REPLAY_ARTIFACTS ?? join(import.meta.dirname, "out");

/** A PNG's width and height, from its IHDR chunk. */
function pngSize(png: Buffer): { width: number; height: number } {
  assert.equal(png.subarray(1, 4).toString("latin1"), "PNG", "a PNG file");
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

/** The ref of the first element of a role in a snapshot, as the agent reads it. */
function refOf(snapshot: string, role: RegExp): number | undefined {
  for (const line of snapshot.split("\n")) {
    const m = /^\[(\d+)\] (\S+)/.exec(line);
    if (m?.[1] && m[2] && role.test(m[2])) return Number(m[1]);
  }
  return undefined;
}

/** The scripted agent: each step reads the last tool result and picks the next call. */
function agent(): (req: EmulatorRequest) => Turn {
  let step = 0;
  let input: number | undefined;
  let button: number | undefined;
  let saved = "";
  return (req) => {
    const last = req.messages.at(-1);
    const result = last?.role === "tool" ? last.text : "";
    const call = (name: string, args: Record<string, unknown> = {}): Turn => ({
      toolCalls: [{ id: `step${step}`, name, args }],
    });
    step += 1;
    switch (step) {
      case 1:
        return call("screenshot");
      case 2:
        return call("browser_navigate", { url: SITE });
      case 3:
        return call("browser_snapshot");
      case 4:
        input = refOf(result, /^(input|textbox)$/);
        button = refOf(result, /button/);
        if (input === undefined || button === undefined) return { text: `No form in the page:\n${result}` };
        return call("browser_act", { ref: input, action: "type", text: NAME });
      case 5:
        return call("browser_act", { ref: button, action: "click" });
      case 6:
        return call("browser_snapshot");
      case 7:
        saved = /Saved: [^\n]+/.exec(result)?.[0] ?? "(not saved)";
        return call("screen_actions", { actions: [{ kind: "click", x: 640, y: 400 }] });
      case 8:
        return call("screenshot");
      case 9:
        return call("write_file", { path: "result.txt", content: `${saved}\n` });
      default:
        return { text: `Done: ${saved}.` };
    }
  };
}

test("computer replay: the agent fills the form on the fixture site and saves the result", {
  skip,
  timeout: 30 * 60_000,
}, async (t) => {
  const cli = new ContainerCli();
  const found = await cli.detect();
  if (!found.ok) return t.skip(`not run: no container runtime (${found.reason})`);

  const dir = mkdtempSync(join(tmpdir(), "replay-"));
  const computers = new ContainerComputers(join(dir, "data"), cli, DEFAULT_IMAGE_DIR);
  const emulator = new ModelEmulator(agent());
  const root = await emulator.start();
  const botId = "replay";
  try {
    const { workspaceDir, sandbox } = await computers.ensure(botId);
    assert.ok(sandbox, "a container computer");
    const docker = new DockerSandboxProvider(computers, cli);
    const desktop = new SharedDesktop(docker, new ControlLeases());
    const handle: SandboxHandle = { botId, provider: docker.id, home: sandbox.home, workspaceDir, ref: sandbox };

    // The fixture site, served inside the sandbox: nothing leaves the container.
    cpSync(join(import.meta.dirname, "site"), join(workspaceDir, "site"), { recursive: true });
    const started = await docker.exec(
      handle,
      {
        argv: ["sh", "-c", "nohup python3 -m http.server 8765 --bind 127.0.0.1 --directory site >/tmp/site.log 2>&1 &"],
      },
      { stdout: () => {}, stderr: () => {} },
      new AbortController().signal,
    );
    assert.equal(started.exitCode, 0, "the fixture site started");
    // A fresh computer starts its desktop and Chromium in the background: wait until the site and DevTools answer.
    let out = "";
    const ready = await docker.exec(
      handle,
      {
        argv: [
          "sh",
          "-c",
          "for i in $(seq 1 90); do " +
            "python3 -c \"import urllib.request as u; u.urlopen('http://127.0.0.1:9222/json/version', timeout=2); " +
            "u.urlopen('http://127.0.0.1:8765/', timeout=2)\" 2>/dev/null && exit 0; sleep 1; done; " +
            "echo 'not ready'; tail -n 20 /tmp/site.log; exit 1",
        ],
        timeoutMs: 120_000,
      },
      { stdout: (c) => (out += c), stderr: (c) => (out += c) },
      new AbortController().signal,
    );
    assert.equal(ready.exitCode, 0, `the browser and the site came up: ${out}`);

    const computer: RunComputer = {
      screen: {
        screenshot: (signal) => desktop.screenshot(handle, signal),
        act: (actions, signal) => desktop.act(handle, actions, signal),
      },
      browser: {
        navigate: (url, signal) => docker.pageBrowser.navigate(handle, url, signal),
        snapshot: (signal) => docker.pageBrowser.snapshot(handle, signal),
        act: (action, signal) => docker.pageBrowser.act(handle, action, signal),
      },
    };
    const provider = new PiProvider({
      id: "ollama",
      sessions: new SessionStore<AgentMessage>(join(dir, "data"), "pi-sessions"),
      target: () => ({
        connection: {
          id: "emulator",
          kind: "openai-compatible",
          baseUrl: `${root}/v1`,
          models: [{ id: "replay-agent", capabilities: { images: true, thinking: false, contextLimit: 200_000 } }],
        },
        model: "replay-agent",
      }),
      tools: defaultTools(),
      maxRetries: 0,
    });
    const events: ProviderEvent[] = [];
    const outcome = await provider.run(
      {
        botId,
        botName: "Replay",
        prompt: `Open ${SITE}, save the name ${NAME}, and write what the page says to result.txt.`,
        workspaceDir,
        sandbox,
        computer,
        instructions: "",
        signal: new AbortController().signal,
      },
      { emit: (e) => events.push(e), requestApproval: async () => ({ allow: true }) },
    );

    // Artifacts first, so a failure still leaves something to look at.
    mkdirSync(ARTIFACTS, { recursive: true });
    const shots = join(workspaceDir, ".screen");
    const pngs = readdirSync(shots)
      .filter((f) => f.endsWith(".png"))
      .sort();
    for (const f of pngs) cpSync(join(shots, f), join(ARTIFACTS, f));
    writeFileSync(join(ARTIFACTS, "events.json"), JSON.stringify(events, null, 2));

    assert.equal(outcome.status, "finished", outcome.error);
    const result = readFileSync(join(workspaceDir, "result.txt"), "utf8");
    cpSync(join(workspaceDir, "result.txt"), join(ARTIFACTS, "result.txt"));
    assert.equal(result.trim(), `Saved: ${NAME}`, "the page saved the name, and the file says so");
    assert.equal(pngs.length, 2, "two screenshots");
    for (const f of pngs) {
      assert.deepEqual(pngSize(readFileSync(join(shots, f))), { width: SCREEN.width, height: SCREEN.height });
    }
    const images = emulator.requests.reduce((n, r) => n + r.messages.reduce((m, msg) => m + msg.images, 0), 0);
    assert.ok(images >= 2, "the model got the screenshots as images");
    const tools = events.flatMap((e) => (e.type === "tool_start" ? [e.tool] : []));
    assert.deepEqual(tools, [
      "screenshot",
      "browser_navigate",
      "browser_snapshot",
      "browser_act",
      "browser_act",
      "browser_snapshot",
      "screen_actions",
      "screenshot",
      "write_file",
    ]);
  } finally {
    await emulator.stop();
    try {
      await computers.remove(botId);
    } catch (err) {
      console.error("couldn't remove the replay computer", err);
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
