// The sandbox contract (#170) against the real cloud services. Not part of `npm test`: it needs keys and spends
// sandbox time. Each vendor reports "not run" without its key.
//
//   BOAT_API_KEY=… DAYTONA_API_KEY=… E2B_API_KEY=… npm run test:live
//
// The E2B desktop (#170) also needs E2B_TEMPLATE, the template built from container/e2b.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { BoatBackend } from "../../src/sandbox/boat.ts";
import { DaytonaBackend } from "../../src/sandbox/daytona.ts";
import { ControlLeases, SharedDesktop } from "../../src/sandbox/desktop.ts";
import { E2bBackend } from "../../src/sandbox/e2b.ts";
import { type RemoteBackend, RemoteSandboxProvider, SandboxIds } from "../../src/sandbox/remote.ts";
import { describeSandboxContract } from "../contract/sandbox-contract.ts";

const dir = mkdtempSync(join(tmpdir(), "sandbox-cloud-live-"));
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
const run = Date.now().toString(36);

const vendors: { name: string; env: string; make: (key: string) => RemoteBackend }[] = [
  { name: "boat", env: "BOAT_API_KEY", make: (key) => new BoatBackend({ apiKey: () => key }) },
  { name: "daytona", env: "DAYTONA_API_KEY", make: (key) => new DaytonaBackend({ apiKey: () => key }) },
  { name: "e2b", env: "E2B_API_KEY", make: (key) => new E2bBackend({ apiKey: () => key }) },
];

for (const v of vendors) {
  const key = process.env[v.env];
  if (!key) {
    test(`sandbox contract, ${v.name} live: not run`, { skip: `only with ${v.env}` }, () => {});
    continue;
  }
  describeSandboxContract(`${v.name} (live)`, {
    provider: new RemoteSandboxProvider(v.make(key), new SandboxIds(join(dir, v.name))),
    botId: (name) => `live-${name}-${run}`,
    print: (out, err, code) => [
      "sh",
      "-c",
      'printf %s "$1"; printf %s "$2" >&2; exit "$3"',
      "sh",
      out,
      err,
      String(code),
    ],
    sleep: () => ["sleep", "60"],
    timeoutMs: 10 * 60_000,
  });
}

// The E2B desktop: started in a sandbox of the owner's template, a screenshot through exec, and its preview host
// refusing the WebSocket upgrade without the traffic token.
const e2bKey = process.env.E2B_API_KEY;
const template = process.env.E2B_TEMPLATE;
if (!e2bKey || !template) {
  test("e2b desktop live: not run", { skip: "only with E2B_API_KEY and E2B_TEMPLATE" }, () => {});
} else {
  test("e2b desktop live: starts, takes a screenshot, and its WebSocket needs the token", {
    timeout: 600_000,
  }, async () => {
    const provider = new RemoteSandboxProvider(
      new E2bBackend({ apiKey: () => e2bKey, template }),
      new SandboxIds(join(dir, "e2b-desktop")),
    );
    const signal = AbortSignal.timeout(300_000);
    const h = await provider.ensure(`live-desktop-${run}`, signal);
    try {
      const ep = await provider.desktop?.liveSession(h, signal);
      assert.ok(ep && "url" in ep);
      const png = await new SharedDesktop(provider, new ControlLeases()).screenshot(h, signal);
      assert.deepEqual([...png.subarray(1, 4)], [0x50, 0x4e, 0x47]); // "PNG"
      const upgrade = {
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-version": "13",
        "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
      };
      const without = await fetch(ep.url, { headers: upgrade, signal });
      assert.ok(without.status === 401 || without.status === 403, `without the token: ${without.status}`);
    } finally {
      await provider.destroy(h, AbortSignal.timeout(60_000));
    }
  });
}
