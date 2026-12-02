// The local-folder sandbox provider (#170): the sandbox contract, with commands run by this Node on this computer.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { LocalSandboxProvider } from "../src/sandbox/local.ts";
import { WorkspaceStore } from "../src/sandbox/workspaces.ts";
import { describeSandboxContract } from "./contract/sandbox-contract.ts";

const data = mkdtempSync(join(tmpdir(), "sandbox-local-"));
after(() => rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
const store = new WorkspaceStore(data);
const provider = new LocalSandboxProvider(store);

let n = 0;
describeSandboxContract("local folder", {
  provider,
  botId: (name) => `${name}-${++n}`,
  print: (out, err, code) => [
    process.execPath,
    "-e",
    `process.stdout.write(${JSON.stringify(out)}); process.stderr.write(${JSON.stringify(err)}); process.exitCode = ${code};`,
  ],
  sleep: () => [process.execPath, "-e", "setTimeout(() => {}, 60000);"],
});

test("local: the workspace is the store's own folder, and a cwd outside it is refused", async () => {
  const h = await provider.ensure("solo", AbortSignal.timeout(5000));
  assert.equal(h.workspaceDir, store.dirOf("solo"));
  assert.ok(existsSync(h.workspaceDir));
  const quiet = { stdout: () => {}, stderr: () => {} };
  await assert.rejects(
    provider.exec(h, { argv: [process.execPath, "-e", ""], cwd: tmpdir() }, quiet, AbortSignal.timeout(5000)),
    /isn't a folder inside the workspace/,
  );
  await assert.rejects(
    provider.exec(h, { argv: [process.execPath, "-e", ""], cwd: "../x" }, quiet, AbortSignal.timeout(5000)),
    /inside the workspace/,
  );
});
