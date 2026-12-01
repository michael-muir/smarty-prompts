// The Daytona sandbox provider (#170), offline: the sandbox contract against the Daytona emulator, and the emulator's
// drift from Daytona's published shapes.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { DaytonaBackend } from "../src/sandbox/daytona.ts";
import { RemoteSandboxProvider, SandboxIds } from "../src/sandbox/remote.ts";
import { describeSandboxContract } from "./contract/sandbox-contract.ts";
import { splitLine, startDaytonaEmulator } from "./emulators/daytona/server.ts";
import { type Recorded, shapeDrift } from "./emulators/sandbox-kit.ts";

const KEY = "dtn_test_key_456";
const emu = await startDaytonaEmulator({ key: KEY });
const data = mkdtempSync(join(tmpdir(), "sandbox-daytona-"));
after(async () => {
  await emu.close();
  rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const provider = new RemoteSandboxProvider(
  new DaytonaBackend({ apiKey: () => KEY, baseUrl: emu.apiUrl, pollMs: 20 }),
  new SandboxIds(data),
);

let n = 0;
describeSandboxContract("daytona (emulator)", {
  provider,
  botId: (name) => `${name}-${++n}`,
  print: (out, err, code) => [
    "js",
    `process.stdout.write(${JSON.stringify(out)}); process.stderr.write(${JSON.stringify(err)}); process.exitCode = ${code};`,
  ],
  sleep: () => ["js", "setTimeout(() => {}, 60000);"],
});

test("daytona: variables and the folder go to the sandbox's shell, quoted", () => {
  assert.deepEqual(splitLine("export A='x y'; export B='it'\"'\"'s'; cd '/home/daytona/my dir' && js 'code'"), {
    env: { A: "x y", B: "it's" },
    cwd: "/home/daytona/my dir",
    command: "js 'code'",
  });
});

test("daytona emulator drift: responses keep the fields and types of Daytona's reference", async () => {
  const recorded = JSON.parse(
    readFileSync(join(import.meta.dirname, "emulators", "daytona", "fixtures", "recorded.json"), "utf8"),
  ) as Recorded[];
  const call = async (method: string, path: string, payload?: unknown) => {
    const res = await fetch(`${emu.url}${path}`, {
      method,
      headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" },
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
    });
    const text = await res.text();
    return { status: res.status, body: text ? (JSON.parse(text) as unknown) : undefined };
  };
  const created = await call("POST", "/api/sandbox", {});
  const id = (created.body as { id: string }).id;
  await new Promise((r) => setTimeout(r, 60));
  await call("POST", `/toolbox/${id}/process/session`, { sessionId: "s1" });
  const exec = await call("POST", `/toolbox/${id}/process/session/s1/exec`, { command: "js 'console.log(1)'" });
  const cmd = (exec.body as { cmdId: string }).cmdId;
  const form = new FormData();
  form.append("file", new Blob(["hello"]), "notes.txt");
  await fetch(`${emu.url}/toolbox/${id}/files/upload-v2?path=/home/daytona/notes.txt`, {
    method: "POST",
    headers: { authorization: `Bearer ${KEY}` },
    body: form,
  });
  for (const r of recorded) {
    const got = await call(r.request.method, r.request.path.replace("{id}", id).replace("{cmd}", cmd), r.request.body);
    assert.equal(got.status, r.response.status, r.request.path);
    assert.deepEqual(shapeDrift(r.response.body, got.body), [], r.request.path);
  }
});
