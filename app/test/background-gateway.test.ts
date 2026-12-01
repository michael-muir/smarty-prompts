// The background gateway and server mode (issue 161), against the real gateway: started detached, adopted by the
// next start, stopped on request; and a server this device signs in to.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { isAlive, readLock } from "../../server/src/gateway-lock.ts";
import { startGateway } from "../src/main/gateway-process.ts";
import { signIn } from "../src/main/server-connect.ts";

const serverDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "server");
const quiet = () => {};
const env = { ...process.env, GATEWAY_URL: "", BOT_COMPUTER: "folder" };

async function until(check: () => boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) return false;
    await new Promise((r) => setTimeout(r, 100));
  }
  return true;
}

test("background: started detached, adopted by the next start, stopped when asked", { timeout: 90_000 }, async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "smarty-bg-"));
  const background = { lockFile: join(dataDir, "gateway.lock"), logFile: join(dataDir, "gateway.log"), version: "1" };
  let pid: number | undefined;
  try {
    const first = await startGateway({ serverDir, env: { ...env, DATA_DIR: dataDir }, log: quiet, background });
    assert.equal(first.detached, true);
    assert.equal(first.spawned, true);
    assert.ok(await until(() => readLock(background.lockFile) !== undefined, 5000), "the gateway wrote its lock");
    const lock = readLock(background.lockFile);
    pid = lock?.pid;
    assert.ok(pid && isAlive(pid));
    assert.ok((await first.client.listBots()).length > 0);

    // The app quits without stopping it; the next start finds it.
    const second = await startGateway({ serverDir, env: { ...env, DATA_DIR: dataDir }, log: quiet, background });
    assert.equal(second.spawned, false, "adopted, not started again");
    assert.equal(second.client.baseUrl, first.client.baseUrl);

    // Only the launch token stops it: a request without it is refused.
    const refused = await fetch(`${second.client.baseUrl}/api/v1/gateway/shutdown`, { method: "POST" });
    assert.equal(refused.status, 401);

    await second.stop();
    assert.equal(isAlive(pid), false, "Quit and stop bots stops it");
    assert.equal(existsSync(background.lockFile), false, "and its lock goes with it");
  } finally {
    if (pid && isAlive(pid)) process.kill(pid);
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
  }
});

test("background: a stale lock is replaced; a different version restarts the gateway", {
  timeout: 90_000,
}, async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "smarty-bg-"));
  const lockFile = join(dataDir, "gateway.lock");
  const pids: number[] = [];
  try {
    const opts = { serverDir, env: { ...env, DATA_DIR: dataDir }, log: quiet };
    const v1 = await startGateway({ ...opts, background: { lockFile, logFile: join(dataDir, "g.log"), version: "1" } });
    await until(() => readLock(lockFile) !== undefined, 5000);
    const first = readLock(lockFile)?.pid;
    assert.ok(first);
    pids.push(first);
    const v2 = await startGateway({ ...opts, background: { lockFile, logFile: join(dataDir, "g.log"), version: "2" } });
    assert.equal(v2.spawned, true, "a new gateway for the new version");
    assert.equal(isAlive(first), false, "the old one made way");
    await until(() => readLock(lockFile)?.pid !== first, 5000);
    const second = readLock(lockFile)?.pid;
    assert.ok(second);
    pids.push(second);
    assert.equal(readLock(lockFile)?.version, "2");
    await v2.stop();
    void v1;
  } finally {
    for (const pid of pids) if (isAlive(pid)) process.kill(pid);
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
  }
});

test("server mode: sign in with an account as this computer, then use the gateway with the device token", {
  timeout: 90_000,
}, async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "smarty-server-"));
  // A server: here, a gateway this test starts, with no launch token the app would know.
  const host = await startGateway({ serverDir, env: { ...env, DATA_DIR: dataDir }, log: quiet });
  try {
    const base = host.client.baseUrl;
    const setup = await fetch(`${base}/api/v1/auth/setup`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${host.token}` },
      body: JSON.stringify({ name: "Mia", password: "correct horse battery" }),
    });
    assert.equal(setup.status, 201);
    await assert.rejects(signIn(base, "Mia", "wrong password!", "Laptop"), /don't match/);
    const issued = await signIn(base, "Mia", "correct horse battery", "Laptop");
    const app = await startGateway({ serverDir, env, log: quiet, server: { url: base, token: issued.token } });
    assert.equal(app.spawned, false);
    assert.equal(app.token, undefined, "no launch token: the local helper stays off");
    assert.ok((await app.client.listBots()).length > 0);
    await assert.rejects(
      startGateway({ serverDir, env, log: quiet, server: { url: base, token: "revoked" }, timeoutMs: 3000 }),
      /401|Unauthorized/,
    );
  } finally {
    await host.stop();
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
  }
});
