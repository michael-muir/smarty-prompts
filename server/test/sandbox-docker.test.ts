// The Docker/Podman sandbox provider (#166), offline: the sandbox contract over a scripted runtime. Lifecycle commands
// go to an in-process fake; `exec` spawns a small script standing in for the CLI, which runs the command's JavaScript.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { ContainerComputers, readInspect, WORKSPACE_LABEL } from "../src/container/computers.ts";
import { ContainerCli, type RunResult } from "../src/container/runtime.ts";
import { DockerSandboxProvider, insideWorkspace, realInsideWorkspace } from "../src/sandbox/docker.ts";
import { describeSandboxContract } from "./contract/sandbox-contract.ts";

const TMP = mkdtempSync(join(tmpdir(), "sandbox-docker-test-"));
after(() => rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const BOX = join(TMP, "box");
mkdirSync(BOX, { recursive: true });
writeFileSync(join(BOX, "Dockerfile"), "FROM scratch\n");

// `exec -i -w <dir> [-e NAME]… <container> js <code>` runs the code; any other exec (the kill by tag) does nothing.
const CLI = join(TMP, "fake-cli.mjs");
writeFileSync(
  CLI,
  `const a = process.argv.slice(2);
if (a[0] === "exec" && a[1] === "-i") {
  const at = a.indexOf("js");
  await import("data:text/javascript," + encodeURIComponent(a[at + 1]));
}
`,
);

/** Containers by name: running or not, and the workspace label they were made with. */
const containers = new Map<string, { running: boolean; label: string; image: string }>();
const images = new Set<string>();
const run = async (args: readonly string[]): Promise<RunResult> => {
  const ok = (stdout = ""): RunResult => ({ code: 0, stdout, stderr: "" });
  const fail = (stderr: string): RunResult => ({ code: 1, stdout: "", stderr });
  const [cmd, ...rest] = args;
  if (cmd === "image" && rest[0] === "inspect") return images.has(rest[1] ?? "") ? ok("[]") : fail("no such image");
  if (cmd === "build") {
    images.add(rest[1] ?? "");
    return ok();
  }
  if (cmd === "container" && rest[0] === "inspect") {
    const c = containers.get(rest[1] ?? "");
    if (!c) return fail("no such container");
    const labels = { [WORKSPACE_LABEL]: c.label, "smartyprompts.layout": "3" };
    return ok(JSON.stringify([{ State: { Running: c.running }, Config: { Image: c.image, Labels: labels } }]));
  }
  if (cmd === "create") {
    const label = args.find((a) => a.startsWith(`${WORKSPACE_LABEL}=`))?.slice(WORKSPACE_LABEL.length + 1) ?? "";
    containers.set(args[args.indexOf("--name") + 1] ?? "", { running: false, label, image: args.at(-1) ?? "" });
    return ok();
  }
  const c = containers.get(rest.at(-1) ?? "");
  if (cmd === "start" || cmd === "stop") {
    if (!c) return fail("no such container");
    c.running = cmd === "start";
    return ok();
  }
  if (cmd === "rm") {
    containers.delete(rest.at(-1) ?? "");
    return ok();
  }
  return fail(`unexpected ${cmd}`);
};

const cli = new ContainerCli({ command: process.execPath, args: [CLI], run });
const computers = new ContainerComputers(join(TMP, "data"), cli, BOX, { runtime: "podman", ready: async () => {} });
const provider = new DockerSandboxProvider(computers, cli);

let n = 0;
describeSandboxContract("docker (scripted runtime)", {
  provider,
  botId: (name) => `${name}-${++n}`,
  print: (out, err, code) => [
    "js",
    `process.stdout.write(${JSON.stringify(out)}); process.stderr.write(${JSON.stringify(err)}); process.exitCode = ${code};`,
  ],
  sleep: () => ["js", "setTimeout(() => {}, 60000);"],
});

test("docker sandbox: the handle carries the container reference the agent CLIs use", async () => {
  const signal = new AbortController().signal;
  const h = await provider.ensure("ref-check", signal);
  try {
    assert.equal(h.provider, "docker");
    assert.deepEqual(h.ref?.cliArgs, [CLI], "a scripted CLI's arguments reach the reference");
    assert.equal(h.ref?.container, "smartyprompts-ref-check");
    assert.equal(h.home, "/home/box");
    await provider.stop(h, signal);
    assert.equal(
      readInspect((await cli.attempt(["container", "inspect", "smartyprompts-ref-check"])).stdout)?.running,
      false,
    );
  } finally {
    await provider.destroy(h, signal);
  }
});

test("docker sandbox: a workspace path can't leave the workspace", () => {
  const root = join(TMP, "ws");
  assert.equal(insideWorkspace(root, "a/b.txt"), join(root, "a", "b.txt"));
  assert.equal(insideWorkspace(root, ""), root);
  for (const bad of ["..", "a/../../b", "/abs", "a\\..\\..\\b", "C:/x"]) {
    assert.throws(() => insideWorkspace(root, bad), /inside the workspace/, bad);
  }
});

test("docker sandbox: a symlink the container made can't reach outside the workspace", async () => {
  const root = join(TMP, "ws-link");
  const outside = join(TMP, "outside");
  mkdirSync(root, { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, "secret.txt"), "host file");
  try {
    symlinkSync(outside, join(root, "escape"), "junction");
  } catch {
    return; // no permission to make links here
  }
  await assert.rejects(realInsideWorkspace(root, "escape/secret.txt"), /inside the workspace/);
  await assert.rejects(realInsideWorkspace(root, "escape/new/file.txt"), /inside the workspace/);
  assert.equal(await realInsideWorkspace(root, "fine/new.txt"), join(root, "fine", "new.txt"));
});
