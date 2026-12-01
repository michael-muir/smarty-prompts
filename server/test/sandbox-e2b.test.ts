// The E2B sandbox provider (#170), offline: the sandbox contract against the E2B emulator, Connect envelopes, and the
// emulator's drift from E2B's published shapes.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { E2bBackend, envelope, envelopes } from "../src/sandbox/e2b.ts";
import { RemoteSandboxProvider, SandboxIds } from "../src/sandbox/remote.ts";
import { describeSandboxContract } from "./contract/sandbox-contract.ts";
import { startE2bEmulator } from "./emulators/e2b/server.ts";
import { type Recorded, shapeDrift } from "./emulators/sandbox-kit.ts";

const KEY = "e2b_test_key_789";
const emu = await startE2bEmulator({ key: KEY });
const data = mkdtempSync(join(tmpdir(), "sandbox-e2b-"));
after(async () => {
  await emu.close();
  rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const provider = new RemoteSandboxProvider(
  new E2bBackend({ apiKey: () => KEY, apiUrl: emu.url, envdUrl: emu.url }),
  new SandboxIds(data),
);

let n = 0;
describeSandboxContract("e2b (emulator)", {
  provider,
  botId: (name) => `${name}-${++n}`,
  print: (out, err, code) => [
    "js",
    `process.stdout.write(${JSON.stringify(out)}); process.stderr.write(${JSON.stringify(err)}); process.exitCode = ${code};`,
  ],
  sleep: () => ["js", "setTimeout(() => {}, 60000);"],
});

test("e2b: Connect envelopes split and join across chunks", async () => {
  const bytes = Buffer.concat([envelope({ a: 1 }), envelope({ b: 2 }), envelope({}, 2)]);
  async function* chunks() {
    for (let i = 0; i < bytes.length; i += 3) yield new Uint8Array(bytes.subarray(i, i + 3));
  }
  const got: { end: boolean; message: unknown }[] = [];
  for await (const e of envelopes(chunks())) got.push(e);
  assert.deepEqual(got, [
    { end: false, message: { a: 1 } },
    { end: false, message: { b: 2 } },
    { end: true, message: {} },
  ]);
});

test("e2b emulator drift: responses keep the fields and types of E2B's reference", async () => {
  const recorded = JSON.parse(
    readFileSync(join(import.meta.dirname, "emulators", "e2b", "fixtures", "recorded.json"), "utf8"),
  ) as Recorded[];
  const created = (await (
    await fetch(`${emu.url}/sandboxes`, {
      method: "POST",
      headers: { "x-api-key": KEY, "content-type": "application/json" },
      body: JSON.stringify({ templateID: "base" }),
    })
  ).json()) as { sandboxID: string; envdAccessToken: string };
  const envd = {
    "e2b-sandbox-id": created.sandboxID,
    "e2b-sandbox-port": "49983",
    "x-access-token": created.envdAccessToken,
  };
  await fetch(`${emu.url}/files?path=/home/user/notes.txt`, { method: "POST", headers: envd, body: "hello" });
  for (const r of recorded) {
    const isEnvd = r.request.path.startsWith("envd:");
    const res = await fetch(`${emu.url}${r.request.path.replace(/^envd:/, "")}`, {
      method: r.request.method,
      headers: { ...(isEnvd ? envd : { "x-api-key": KEY }), "content-type": "application/json" },
      body: JSON.stringify(r.request.body),
    });
    assert.equal(res.status, r.response.status, r.request.path);
    assert.deepEqual(shapeDrift(r.response.body, await res.json()), [], r.request.path);
  }
});
