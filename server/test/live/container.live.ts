// Live check of bot containers (#100) on a real Docker or Podman. Not part of `npm test`: it needs a running runtime,
// and the network for the first image build (a minute, once).
//
//   LIVE_CONTAINERS=1 npm run test:live          (CONTAINER_CLI=<path> to pick the runtime)
//
// A bot's shell runs in its container: it can't see a file on the host outside its workspace, what it writes outside
// its home stays in the container, its files survive a restart, and Stop ends a command inside the container too.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ContainerComputers, containerName, DEFAULT_IMAGE_DIR } from "../../src/container/computers.ts";
import { ContainerCli } from "../../src/container/runtime.ts";
import { shellTool } from "../../src/tools/index.ts";
import type { SandboxRef } from "../../src/types.ts";

const skip = process.env.LIVE_CONTAINERS !== "1" && "only with LIVE_CONTAINERS=1";

test("containers, live: a bot's commands stay in its container", { skip, timeout: 20 * 60_000 }, async (t) => {
  const cli = new ContainerCli();
  const found = await cli.detect();
  if (!found.ok) return t.skip(`no runtime: ${found.reason}`);
  const dir = mkdtempSync(join(tmpdir(), "container-live-"));
  const computers = new ContainerComputers(join(dir, "data"), cli, DEFAULT_IMAGE_DIR);
  const tool = shellTool();
  const sh = async (sandbox: SandboxRef, command: string, signal = new AbortController().signal) =>
    tool.run({ command }, { workspaceDir: "", sandbox, signal });
  try {
    const { workspaceDir, sandbox } = await computers.ensure("live-a");
    assert.ok(sandbox, "a container, not a folder");
    // Up to date as the runtime reports it: a second run keeps the same container (not a new one each time).
    const idOf = async () =>
      (await cli.must(["container", "inspect", "--format", "{{.Id}}", containerName("live-a")])).trim();
    const firstId = await idOf();
    await computers.ensure("live-a");
    assert.equal(await idOf(), firstId, "the same container");

    const os = await sh(sandbox, "grep '^ID=' /etc/os-release; pwd; hostname");
    assert.match(os.output, /ID=debian/);
    assert.match(os.output, /\/home\/box/);
    assert.match(os.output, /live-a/);

    // Its desktop (#106): running, used by graphical commands, and served on this computer over VNC with a password.
    const desk = await sh(
      sandbox,
      "sleep 2; echo DISPLAY=$DISPLAY; xdpyinfo | sed -n 2p; ps -eo comm | sort -u | tr '\\n' ' '",
    );
    assert.match(desk.output, /DISPLAY=:1/);
    assert.match(desk.output, /version number/);
    for (const p of ["Xvfb", "openbox", "tint2", "x11vnc", "websockify"]) assert.match(desk.output, new RegExp(p));
    const { port, password } = await computers.desktop("live-a");
    assert.match(password, /^[A-Za-z0-9]{8}$/);
    const handshake = await new Promise<string>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}`, ["binary"]);
      ws.binaryType = "arraybuffer";
      let step = 0;
      ws.onmessage = (e) => {
        const b = Buffer.from(e.data as ArrayBuffer);
        if (step === 0) {
          step = 1;
          ws.send(Buffer.from("RFB 003.008\n"));
          return;
        }
        ws.close();
        resolve([...b.subarray(1, 1 + (b[0] ?? 0))].join(","));
      };
      ws.onerror = () => reject(new Error("no desktop on that port"));
      setTimeout(() => reject(new Error("the desktop didn't answer")), 10_000);
    });
    assert.equal(handshake, "2", "VNC asks for the password, and only that");

    // A file on the host, next to (not in) the workspace: nowhere to be found from inside.
    const marker = `smarty-host-marker-${Date.now()}`;
    writeFileSync(join(dir, marker), "host only");
    const look = await sh(
      sandbox,
      `find / -xdev -name '${marker}' 2>/dev/null | head -1; ls /mnt 2>/dev/null | head -3; echo done`,
    );
    assert.doesNotMatch(look.output, new RegExp(marker), "the host's file isn't visible");
    assert.match(look.output, /done/);

    // Writing outside its home stays in the container.
    await sh(sandbox, "echo inside > /tmp/only-here.txt");
    assert.equal(existsSync(join(tmpdir(), "only-here.txt")), false);

    // Its home is the workspace: files written there are on the host, and survive a restart.
    await sh(sandbox, "echo kept > notes.txt");
    assert.equal(readFileSync(join(workspaceDir, "notes.txt"), "utf8").trim(), "kept");
    await cli.must(["stop", "-t", "1", containerName("live-a")]);
    const again = await computers.ensure("live-a");
    assert.ok(again.sandbox);
    assert.match((await sh(again.sandbox, "cat notes.txt")).output, /kept/);

    // Stop ends the command inside the container, children included.
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 1500);
    const started = Date.now();
    const stopped = await sh(again.sandbox, "sleep 300 & sleep 301; echo never", stop.signal);
    assert.equal(stopped.ok, false);
    assert.ok(Date.now() - started < 8000, "returned promptly");
    await new Promise((r) => setTimeout(r, 1000));
    const left = await sh(again.sandbox, "ps -eo args | grep -c '^sleep 30[01]' || true");
    assert.match(left.output, /\n0\s*$/, `no sleeps left: ${left.output}`);

    // A second bot has its own container and doesn't see the first one's files.
    const other = await computers.ensure("live-b");
    assert.ok(other.sandbox);
    assert.doesNotMatch((await sh(other.sandbox, "ls; echo end")).output, /notes\.txt/);
  } finally {
    await computers.remove("live-a").catch(() => {});
    await computers.remove("live-b").catch(() => {});
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
