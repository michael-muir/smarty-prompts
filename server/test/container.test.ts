// Bot containers (#100), offline: the runtime check, one container per bot and when it's remade, and the shell tool
// running inside it. A scripted CLI stands in for Docker or Podman; container.live.ts checks a real one.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { shellTool } from "../src/agent/tools.ts";
import {
  BOX_HOME,
  ContainerComputers,
  containerName,
  createArgs,
  imageTag,
  readInspect,
  sameFolder,
} from "../src/container/computers.ts";
import { ContainerCli, type RunResult } from "../src/container/runtime.ts";
import type { SandboxRef } from "../src/types.ts";

const TMP = mkdtempSync(join(tmpdir(), "container-test-"));
after(() => rmSync(TMP, { recursive: true, force: true }));

const DOCKERFILE_DIR = join(TMP, "box");
const DOCKERFILE = "FROM scratch\n";
{
  const { mkdirSync } = await import("node:fs");
  mkdirSync(DOCKERFILE_DIR, { recursive: true });
  writeFileSync(join(DOCKERFILE_DIR, "Dockerfile"), DOCKERFILE);
}
const IMAGE = imageTag(DOCKERFILE);

/** A scripted runtime: containers it knows, with their image, mount and state; every command it was given. */
class FakeRuntime {
  readonly calls: string[][] = [];
  readonly containers = new Map<string, { image: string; source: string; running: boolean }>();
  images = new Set<string>();

  run = async (args: readonly string[]): Promise<RunResult> => {
    this.calls.push([...args]);
    const ok = (stdout = ""): RunResult => ({ code: 0, stdout, stderr: "" });
    const fail = (stderr: string): RunResult => ({ code: 1, stdout: "", stderr });
    const [cmd, ...rest] = args;
    if (cmd === "info") return ok("{}");
    if (cmd === "image" && rest[0] === "inspect")
      return this.images.has(rest[1] ?? "") ? ok("[]") : fail("no such image");
    if (cmd === "build") {
      this.images.add(rest[1] ?? "");
      return ok();
    }
    if (cmd === "container" && rest[0] === "inspect") {
      const c = this.containers.get(rest[1] ?? "");
      if (!c) return fail("no such container");
      return ok(
        JSON.stringify([
          {
            State: { Running: c.running },
            Config: { Image: c.image },
            Mounts: [{ Destination: BOX_HOME, Source: c.source }],
          },
        ]),
      );
    }
    if (cmd === "create") {
      const name = args[args.indexOf("--name") + 1] ?? "";
      const mount = args[args.indexOf("--mount") + 1] ?? "";
      const source = /source=([^,]+)/.exec(mount)?.[1] ?? "";
      this.containers.set(name, { image: args[args.length - 3] ?? "", source, running: false });
      return ok();
    }
    if (cmd === "start") {
      const c = this.containers.get(rest[0] ?? "");
      if (!c) return fail("no such container");
      c.running = true;
      return ok();
    }
    if (cmd === "rm") {
      this.containers.delete(rest[1] ?? "");
      return ok();
    }
    return fail(`unexpected ${cmd}`);
  };

  verbs(): string[] {
    return this.calls.map((c) => (c[0] === "container" || c[0] === "image" ? `${c[0]} ${c[1]}` : (c[0] ?? "")));
  }
}

function setup() {
  const fake = new FakeRuntime();
  const cli = new ContainerCli({ command: "podman", run: fake.run });
  const computers = new ContainerComputers(join(TMP, "data"), cli, DOCKERFILE_DIR);
  return { fake, cli, computers };
}

test("containers: the runtime check names what's missing or stopped", async () => {
  assert.deepEqual(await new ContainerCli({ command: "" }).detect(), {
    ok: false,
    reason: "no Docker or Podman found",
  });
  const stopped = new ContainerCli({
    command: "podman",
    run: async () => ({ code: 125, stdout: "", stderr: "Error: unable to connect to Podman socket\nmore" }),
  });
  assert.deepEqual(await stopped.detect(), {
    ok: false,
    reason: "Podman isn't running (Error: unable to connect to Podman socket)",
  });
  const docker = new ContainerCli({
    command: "C:\\bin\\docker.exe",
    run: async () => ({ code: 0, stdout: "{}", stderr: "" }),
  });
  assert.deepEqual(await docker.detect(), { ok: true, runtime: "docker" });
});

test("containers: a bot gets its own container, its workspace mounted as its home, safely set up", async () => {
  const { fake, computers } = setup();
  const computer = await computers.ensure("alpha");
  assert.deepEqual(fake.verbs(), ["image inspect", "build", "container inspect", "create", "start"]);
  const create = fake.calls.find((c) => c[0] === "create") ?? [];
  assert.deepEqual(create, createArgs("alpha", computer.workspaceDir, IMAGE));
  assert.ok(create.includes(`type=bind,source=${computer.workspaceDir},target=${BOX_HOME}`));
  assert.ok(create.includes("no-new-privileges"));
  assert.deepEqual(computer.sandbox, {
    cli: "podman",
    container: containerName("alpha"),
    home: BOX_HOME,
    shell: "bash",
  });

  // Running and up to date: nothing to do but check. A second bot gets a container of its own.
  fake.calls.length = 0;
  await computers.ensure("alpha");
  assert.deepEqual(fake.verbs(), ["container inspect"]);
  await computers.ensure("beta");
  assert.ok(fake.containers.has(containerName("beta")));
  assert.equal(fake.containers.size, 2);
});

test("containers: a stopped container is started; an out-of-date one is replaced; two runs share one setup", async () => {
  const { fake, computers } = setup();
  const { workspaceDir } = await computers.ensure("gamma");
  const name = containerName("gamma");
  const c = fake.containers.get(name);
  assert.ok(c);
  c.running = false;
  fake.calls.length = 0;
  await computers.ensure("gamma");
  assert.deepEqual(fake.verbs(), ["container inspect", "start"]);

  c.image = "smartyprompts-box:old";
  fake.calls.length = 0;
  await computers.ensure("gamma");
  assert.deepEqual(fake.verbs(), ["container inspect", "rm", "create", "start"]);
  assert.equal(fake.containers.get(name)?.image, IMAGE);
  assert.ok(sameFolder(fake.containers.get(name)?.source ?? "", workspaceDir));

  fake.calls.length = 0;
  fake.containers.delete(name);
  await Promise.all([computers.ensure("gamma"), computers.ensure("gamma")]);
  assert.equal(fake.calls.filter((c2) => c2[0] === "create").length, 1, "created once");
});

test("containers: removing a bot removes its container and its files", async () => {
  const { fake, computers } = setup();
  await computers.ensure("delta");
  await computers.remove("delta");
  assert.equal(fake.containers.has(containerName("delta")), false);
  await assert.rejects(computers.ensure("../x"), /Invalid bot id/);
});

test("containers: reading inspect output, and matching the mount however the runtime writes it", () => {
  assert.deepEqual(
    readInspect(
      JSON.stringify([
        { State: { Running: true }, ImageName: "img", Mounts: [{ Destination: BOX_HOME, Source: "/x" }] },
      ]),
    ),
    { running: true, image: "img", mountSource: "/x" },
  );
  assert.equal(readInspect("not json"), undefined);
  assert.ok(sameFolder("/mnt/d/GitHub/data/bots/a/computer", "D:\\GitHub\\data\\bots\\a\\computer"));
  assert.ok(sameFolder("/home/me/data/bots/a/computer/", "/home/me/data/bots/a/computer"));
  assert.ok(!sameFolder("/mnt/d/other", "D:\\GitHub"));
});

test("containers: the shell tool runs bash inside the container, secrets by name only", async () => {
  // A fake CLI that answers `exec` by printing what it was asked: its arguments and the secret it can see.
  const fakeCli = join(TMP, "fake-cli.mjs");
  writeFileSync(
    fakeCli,
    "process.stdout.write(JSON.stringify({ args: process.argv.slice(2), token: process.env.API_TOKEN ?? null }));\n",
  );
  const sandbox: SandboxRef = {
    cli: process.execPath,
    cliArgs: [fakeCli],
    container: "smartyprompts-x",
    home: BOX_HOME,
    shell: "bash",
  };
  const tool = shellTool();
  assert.match(tool.specFor?.({ inContainer: true }).description ?? "", /Run a bash command/);
  assert.equal(tool.noteFor?.({ inContainer: true }), "The shell tool uses bash, so write commands in its syntax.");
  const r = await tool.run(
    { command: "echo hi" },
    {
      workspaceDir: TMP,
      sandbox,
      signal: new AbortController().signal,
      secrets: () => ({ API_TOKEN: "s3cret-value" }),
    },
  );
  assert.equal(r.ok, true);
  const printed = JSON.parse(r.output.replace(/^Exit code 0\n/, "")) as { args: string[]; token: string | null };
  const tagAt = printed.args.indexOf("SMARTY_RUN");
  assert.ok(tagAt > 0, "the command is tagged, for Stop");
  assert.deepEqual(printed.args.slice(0, 4), ["exec", "-i", "-w", BOX_HOME]);
  assert.ok(printed.args.includes("API_TOKEN"), "the secret's name is on the command line");
  assert.ok(!printed.args.join(" ").includes("s3cret-value"), "its value isn't");
  assert.deepEqual(printed.args.slice(-4), ["smartyprompts-x", "bash", "-lc", "echo hi"]);
  assert.equal(printed.token, "[secret API_TOKEN]", "the value reached the CLI's environment (and output is redacted)");
});
