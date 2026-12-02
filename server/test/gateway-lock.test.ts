// The background gateway's lock file (issue 161): checked when read, owner-only, and removed only by its own gateway.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { isAlive, parseLock, readLock, removeLock, writeLock } from "../src/gateway-lock.ts";

const lock = {
  pid: process.pid,
  port: 8787,
  token: "a".repeat(64),
  startedAt: "2026-12-01T00:00:00.000Z",
  version: "1",
};

test("gateway lock: written, read back, and damaged files read as none", () => {
  const dir = mkdtempSync(join(tmpdir(), "smarty-lock-"));
  try {
    const file = join(dir, "gateway.lock");
    assert.equal(readLock(file), undefined);
    writeLock(file, lock);
    assert.deepEqual(readLock(file), lock);
    if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
    writeFileSync(file, "{not json");
    assert.equal(readLock(file), undefined);
    assert.equal(parseLock(JSON.stringify({ ...lock, port: 70000 })), undefined);
    assert.equal(parseLock(JSON.stringify({ ...lock, token: "short" })), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("gateway lock: removed by its own gateway, never one a newer gateway wrote", () => {
  const dir = mkdtempSync(join(tmpdir(), "smarty-lock-"));
  try {
    const file = join(dir, "gateway.lock");
    writeLock(file, { ...lock, pid: process.pid + 1 });
    removeLock(file);
    assert.equal(existsSync(file), true);
    removeLock(file, process.pid + 1);
    assert.equal(existsSync(file), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("gateway lock: this process is alive; an unused id isn't", () => {
  assert.equal(isAlive(process.pid), true);
  assert.equal(isAlive(2 ** 22 + 12345), false);
});
