// The shared desktop (#167): screen actions as xdotool argv through exec, screenshots, and Take control pausing the
// bot's actions until Hand back. Offline: a fake provider records what it's asked to run.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ControlLeases, SharedDesktop, xdotoolArgs } from "../src/sandbox/desktop.ts";
import { hostFolderFiles } from "../src/sandbox/docker.ts";
import type { ExecRequest, SandboxHandle, SandboxProvider } from "../src/sandbox/types.ts";
import { readAction, screenTools } from "../src/tools/screen.ts";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

function fakeProvider() {
  const ran: ExecRequest[] = [];
  const provider: SandboxProvider = {
    id: "docker",
    files: hostFolderFiles,
    ensure: () => Promise.reject(new Error("not used")),
    stop: async () => {},
    destroy: async () => {},
    async exec(_h, req, out) {
      ran.push(req);
      if (req.argv[0] === "sh") out.stdout(PNG.toString("base64"));
      return { exitCode: 0, timedOut: false, aborted: false };
    },
  };
  return { provider, ran };
}

const handle: SandboxHandle = { botId: "nova", provider: "docker", home: "/home/box", workspaceDir: "" };
const live = () => new AbortController().signal;

test("desktop: actions become xdotool argv; bad ones are refused before anything runs", async () => {
  assert.deepEqual(xdotoolArgs({ kind: "click", x: 10, y: 20, double: true }), [
    "mousemove",
    "10",
    "20",
    "click",
    "--repeat",
    "2",
    "1",
  ]);
  assert.deepEqual(xdotoolArgs({ kind: "type", text: "rm -rf / && echo" }), [
    "type",
    "--delay",
    "12",
    "--",
    "rm -rf / && echo",
  ]);
  assert.deepEqual(xdotoolArgs({ kind: "key", keys: "ctrl+l Return" }), ["key", "--", "ctrl+l", "Return"]);
  assert.deepEqual(xdotoolArgs({ kind: "scroll", x: 1, y: 1, dx: 0, dy: -3 }), [
    "mousemove",
    "1",
    "1",
    "click",
    "--repeat",
    "3",
    "4",
  ]);
  assert.throws(() => xdotoolArgs({ kind: "click", x: 5000, y: 1 }), /isn't on the/);
  assert.throws(() => xdotoolArgs({ kind: "key", keys: "Return; reboot" }), /xdotool names/);
  assert.throws(() => readAction({ kind: "fly" }), /kind is one of/);

  const { provider, ran } = fakeProvider();
  const desktop = new SharedDesktop(provider, new ControlLeases());
  await assert.rejects(
    desktop.act(
      handle,
      [
        { kind: "move", x: 1, y: 1 },
        { kind: "move", x: -1, y: 0 },
      ],
      live(),
    ),
    /isn't on the/,
  );
  assert.equal(ran.length, 0, "nothing ran");
  await desktop.act(handle, [{ kind: "move", x: 1, y: 1 }], live());
  assert.deepEqual(ran[0]?.argv, ["xdotool", "mousemove", "1", "1"]);
  assert.equal(ran[0]?.env?.DISPLAY, ":1");
});

test("desktop: Take control pauses the bot's actions until Hand back; looking still works", async () => {
  const { provider } = fakeProvider();
  const leases = new ControlLeases();
  const desktop = new SharedDesktop(provider, leases);
  leases.takeControl("nova");
  await assert.rejects(desktop.act(handle, [{ kind: "move", x: 1, y: 1 }], live()), /The user has control/);
  assert.deepEqual(Buffer.from(await desktop.screenshot(handle, live())), PNG);
  let back = "";
  leases.onHandBack((id) => {
    back = id;
  });
  leases.handBack("nova");
  assert.equal(back, "nova");
  await desktop.act(handle, [{ kind: "move", x: 1, y: 1 }], live());
});

test("screen tools: a screenshot lands in the workspace; actions say when the user has control", async () => {
  const dir = mkdtempSync(join(tmpdir(), "screen-tools-"));
  try {
    const { provider } = fakeProvider();
    const leases = new ControlLeases();
    const [shot, act] = screenTools(new SharedDesktop(provider, leases), handle);
    assert.ok(shot && act);
    const r = await shot.run({}, { workspaceDir: dir, signal: live() });
    assert.equal(r.ok, true);
    const saved = /\.screen\/(screen-\d+\.png)/.exec(r.output)?.[1] ?? "";
    assert.deepEqual(readFileSync(join(dir, ".screen", saved)), PNG);

    leases.takeControl("nova");
    const refused = await act.run({ actions: [{ kind: "click", x: 1, y: 1 }] }, { workspaceDir: dir, signal: live() });
    assert.deepEqual(refused, {
      ok: false,
      output: "The user has control of the screen. Wait until they hand it back.",
    });
    leases.handBack("nova");
    assert.equal(
      (await act.run({ actions: [{ kind: "key", keys: "Return" }] }, { workspaceDir: dir, signal: live() })).ok,
      true,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
