// The Boat sandbox provider (#170), offline: the sandbox contract against the Boat emulator, the emulator's drift
// from Boat's published shapes, and keys kept out of errors.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { BoatBackend } from "../src/sandbox/boat.ts";
import { RemoteSandboxProvider, SandboxIds, vendorFetch } from "../src/sandbox/remote.ts";
import { describeSandboxContract } from "./contract/sandbox-contract.ts";
import { startBoatEmulator } from "./emulators/boat/server.ts";
import { type Recorded, shape } from "./emulators/sandbox-kit.ts";

const KEY = "boat_test_key_123";
const emu = await startBoatEmulator({ key: KEY });
const data = mkdtempSync(join(tmpdir(), "sandbox-boat-"));
after(async () => {
  await emu.close();
  rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const provider = new RemoteSandboxProvider(
  new BoatBackend({ apiKey: () => KEY, baseUrl: emu.url, pollMs: 10 }),
  new SandboxIds(data),
);

let n = 0;
describeSandboxContract("boat (emulator)", {
  provider,
  botId: (name) => `${name}-${++n}`,
  print: (out, err, code) => [
    "js",
    `process.stdout.write(${JSON.stringify(out)}); process.stderr.write(${JSON.stringify(err)}); process.exitCode = ${code};`,
  ],
  sleep: () => ["js", "setTimeout(() => {}, 60000);"],
});

test("boat emulator drift: responses keep the fields and types of Boat's reference", async () => {
  const recorded = JSON.parse(
    readFileSync(join(import.meta.dirname, "emulators", "boat", "fixtures", "recorded.json"), "utf8"),
  ) as Recorded[];
  const call = async (method: string, path: string, payload?: unknown) => {
    const res = await fetch(`${emu.url}${path}`, {
      method,
      headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" },
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
    });
    return { status: res.status, body: (await res.json()) as unknown };
  };
  const created = await call("POST", "/sandboxes", {});
  const id = (created.body as { sandbox: { id: string } }).sandbox.id;
  await new Promise((r) => setTimeout(r, 60));
  await call("PUT", `/sandboxes/${id}/files`, { path: "notes.txt", content: "hello" });
  for (const r of recorded) {
    const got = await call(r.request.method, r.request.path.replace("{id}", id), r.request.body);
    assert.equal(got.status, r.response.status, r.request.path);
    const have = new Set(shape(got.body));
    for (const field of shape(r.response.body)) {
      // A null in the reference may be a value here, and the reverse.
      const [name] = field.split(":");
      assert.ok(
        have.has(field) || [...have].some((h) => h.startsWith(`${name}:`) && field.endsWith("null")),
        `${r.request.path}: ${field}`,
      );
    }
  }
});

test("boat: a vendor error never carries the key", async () => {
  const echo = createServer((req, res) => {
    res.writeHead(400, { "content-type": "application/json" });
    res.end(JSON.stringify({ message: `bad key ${req.headers.authorization ?? ""}` }));
  });
  await new Promise<void>((r) => echo.listen(0, "127.0.0.1", r));
  try {
    const url = `http://127.0.0.1:${(echo.address() as AddressInfo).port}`;
    await assert.rejects(
      vendorFetch("Boat", url, { headers: { authorization: `Bearer ${KEY}` }, signal: AbortSignal.timeout(5000) }, [
        KEY,
      ]),
      (err: Error) => !err.message.includes(KEY) && /\[key\]/.test(err.message),
    );
    const noKey = new BoatBackend({ apiKey: () => undefined, baseUrl: url });
    await assert.rejects(noKey.create("x", AbortSignal.timeout(5000)), /Add a Boat API key/);
  } finally {
    echo.closeAllConnections();
    await new Promise((r) => echo.close(r));
  }
});
