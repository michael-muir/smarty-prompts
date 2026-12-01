// The sandbox contract (#170) against the real cloud services. Not part of `npm test`: it needs keys and spends
// sandbox time. Each vendor reports "not run" without its key.
//
//   BOAT_API_KEY=… DAYTONA_API_KEY=… E2B_API_KEY=… npm run test:live
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { BoatBackend } from "../../src/sandbox/boat.ts";
import { DaytonaBackend } from "../../src/sandbox/daytona.ts";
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
