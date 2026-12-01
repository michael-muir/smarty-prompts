// The sandbox contract (#166) on a real Docker or Podman. Not part of `npm test`: it needs a running runtime, and the
// network for the first image build. Without them it reports "not run".
//
//   LIVE_CONTAINERS=1 npm run test:live          (CONTAINER_CLI=<path> to pick the runtime)
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { ContainerComputers, DEFAULT_IMAGE_DIR } from "../../src/container/computers.ts";
import { ContainerCli } from "../../src/container/runtime.ts";
import { DockerSandboxProvider } from "../../src/sandbox/docker.ts";
import { describeSandboxContract } from "../contract/sandbox-contract.ts";

const cli = new ContainerCli();
const found = process.env.LIVE_CONTAINERS === "1" ? await cli.detect() : undefined;

if (found?.ok) {
  const dir = mkdtempSync(join(tmpdir(), "sandbox-live-"));
  after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const computers = new ContainerComputers(join(dir, "data"), cli, DEFAULT_IMAGE_DIR, { runtime: found.runtime });
  const run = Date.now().toString(36);
  describeSandboxContract(`${found.runtime} (live)`, {
    provider: new DockerSandboxProvider(computers, cli),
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
    timeoutMs: 20 * 60_000,
  });
} else {
  const why = found ? `no runtime: ${found.ok ? "" : found.reason}` : "only with LIVE_CONTAINERS=1";
  test("sandbox contract, live: not run", { skip: why }, () => {});
}
