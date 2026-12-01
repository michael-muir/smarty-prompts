// The local helper's supervision (#30): the helper stops when the app's IPC channel closes or its leases stop coming,
// and the app starts it again when it stops on its own.
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { superviseHelper } from "../src/main/local-helper.ts";

const SERVER = resolve(fileURLToPath(import.meta.url), "..", "..", "..", "server");
/** Nothing listens here: the helper keeps retrying, which is all these tests need. */
const NOWHERE = "http://127.0.0.1:9";

function startHelper(
  dataDir: string,
  env: Record<string, string> = {},
): { child: ChildProcess; exited: Promise<number | null> } {
  const child = spawn("node", [join("src", "local", "main.ts")], {
    cwd: SERVER,
    env: { ...process.env, GATEWAY_URL: NOWHERE, LOCAL_DATA_DIR: dataDir, ...env },
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  const exited = new Promise<number | null>((r) => child.once("exit", (code) => r(code)));
  return { child, exited };
}

const within = <T>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<"timeout">((r) => setTimeout(() => r("timeout"), ms).unref())]);

test("helper: it stops when the app's channel closes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "helper-ipc-"));
  try {
    const { child, exited } = startHelper(dir);
    await new Promise((r) => child.once("spawn", r));
    child.send({ type: "lease" });
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(child.exitCode, null, "running while supervised");
    child.disconnect();
    assert.equal(await within(exited, 10_000), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("helper: it stops when the leases stop coming", async () => {
  const dir = mkdtempSync(join(tmpdir(), "helper-lease-"));
  try {
    const { exited } = startHelper(dir, { LOCAL_LEASE_TIMEOUT_MS: "800" });
    // No lease sent: it must go on its own, channel still open.
    assert.equal(await within(exited, 10_000), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("helper: it won't start without the app's channel", async () => {
  const dir = mkdtempSync(join(tmpdir(), "helper-alone-"));
  try {
    const child = spawn("node", [join("src", "local", "main.ts")], {
      cwd: SERVER,
      env: { ...process.env, GATEWAY_URL: NOWHERE, LOCAL_DATA_DIR: dir },
      stdio: "ignore",
    });
    const code = await within(new Promise((r) => child.once("exit", r)), 10_000);
    assert.equal(code, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("helper: the app starts it again when it stops, and stops it for good on quit", async () => {
  const dir = mkdtempSync(join(tmpdir(), "helper-restart-"));
  try {
    const script = join(dir, "dies.mjs");
    writeFileSync(script, "process.exit(1);\n");
    const lines: string[] = [];
    const s = superviseHelper({
      serverDir: SERVER,
      gatewayUrl: NOWHERE,
      dataDir: dir,
      entry: script,
      restartMs: 50,
      restartMaxMs: 100,
      log: (l) => lines.push(l),
    });
    for (let i = 0; i < 200 && s.starts < 3; i++) await new Promise((r) => setTimeout(r, 25));
    assert.ok(s.starts >= 3, `started ${s.starts} times`);
    assert.ok(lines.some((l) => /starting it again/.test(l)));
    await s.stop();
    const after = s.starts;
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(s.starts, after, "no restart after stop");
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("helper: stopping the supervisor stops a running helper", async () => {
  const dir = mkdtempSync(join(tmpdir(), "helper-stop-"));
  try {
    const lines: string[] = [];
    const s = superviseHelper({ serverDir: SERVER, gatewayUrl: NOWHERE, dataDir: dir, log: (l) => lines.push(l) });
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(s.starts, 1);
    const began = Date.now();
    await s.stop();
    assert.ok(Date.now() - began < 6000);
    assert.ok(
      lines.some((l) => /stopping: the app asked/.test(l)),
      lines.join("\n"),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
