// Bot containers (#100), offline: the runtime check, one container per bot and when it's remade, and the shell tool
// running inside it. A scripted CLI stands in for Docker or Podman; container.live.ts checks a real one.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, test } from "node:test";
import {
  BOX_HOME,
  ContainerComputers,
  containerName,
  createArgs,
  hostUser,
  imageTag,
  imageTagOf,
  normImage,
  readInspect,
  readPassword,
  sameFolder,
  vncPassword,
  WORKSPACE_LABEL,
} from "../src/container/computers.ts";
import { ContainerCli, type RunResult } from "../src/container/runtime.ts";
import { shellTool } from "../src/tools/index.ts";
import type { SandboxRef } from "../src/types.ts";

const TMP = mkdtempSync(join(tmpdir(), "container-test-"));
after(() => rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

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
  readonly containers = new Map<
    string,
    { image: string; source: string; label: string; layout: string; running: boolean; password: string }
  >();
  images = new Set<string>();
  /** The runtime has stopped: every command fails as Docker's would. */
  down = false;
  /** inspect answers with output that isn't JSON. */
  garbledInspect = false;

  /** The environment the last command was given (values kept off the command line). */
  lastEnv: Readonly<Record<string, string>> = {};

  run = async (args: readonly string[], opts?: { env?: Readonly<Record<string, string>> }): Promise<RunResult> => {
    this.calls.push([...args]);
    this.lastEnv = opts?.env ?? {};
    const ok = (stdout = ""): RunResult => ({ code: 0, stdout, stderr: "" });
    const fail = (stderr: string): RunResult => ({ code: 1, stdout: "", stderr });
    const [cmd, ...rest] = args;
    if (this.down) return fail("Cannot connect to the Docker daemon. Is the docker daemon running?");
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
      if (this.garbledInspect) return ok("WARN something\n{not json");
      return ok(
        JSON.stringify([
          {
            State: { Running: c.running },
            // As Podman reports them: the registry prefix on the image, the mount in the machine's own form.
            Config: {
              Env: [`VNC_PASSWORD=${c.password}`, "HOME=/home/box"],
              Image: `localhost/${c.image}`,
              Labels: { [WORKSPACE_LABEL]: c.label, "smartyprompts.layout": c.layout },
            },
            Mounts: [{ Destination: BOX_HOME, Source: `/mnt/wsl/elsewhere${c.source.length}` }],
          },
        ]),
      );
    }
    if (cmd === "create") {
      const name = args[args.indexOf("--name") + 1] ?? "";
      const mount = args[args.indexOf("--mount") + 1] ?? "";
      if (this.containers.has(name)) return fail(`the container name "${name}" is already in use`);
      const source = /source=([^,]+)/.exec(mount)?.[1] ?? "";
      const label = args.find((a) => a.startsWith(`${WORKSPACE_LABEL}=`))?.slice(WORKSPACE_LABEL.length + 1) ?? "";
      const layout = args.find((a) => a.startsWith("smartyprompts.layout="))?.split("=")[1] ?? "";
      this.containers.set(name, {
        image: args[args.length - 1] ?? "",
        source,
        label,
        layout,
        running: false,
        password: this.lastEnv.VNC_PASSWORD ?? "",
      });
      return ok();
    }
    if (cmd === "port") {
      const c = this.containers.get(rest[0] ?? "");
      return c?.running ? ok("127.0.0.1:41234\n") : fail("no port");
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
  const computers = new ContainerComputers(join(TMP, "data"), cli, DOCKERFILE_DIR, {
    runtime: "podman",
    ready: async () => {},
  });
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
  assert.deepEqual(fake.verbs(), ["image inspect", "build", "container inspect", "rm", "create", "start"]);
  const create = fake.calls.find((c) => c[0] === "create") ?? [];
  const signin = resolve(TMP, "data", "bots", "alpha", "signin");
  assert.deepEqual(create, createArgs("alpha", computer.workspaceDir, IMAGE, undefined, signin));
  assert.equal(computer.workspaceDir, resolve(TMP, "data", "workspaces", "alpha"), "in the workspace store (#168)");
  assert.ok(create.includes(`type=bind,source=${computer.workspaceDir},target=${BOX_HOME}`));
  assert.ok(create.includes("no-new-privileges"));
  assert.deepEqual(computer.sandbox, {
    cli: "podman",
    container: containerName("alpha"),
    home: BOX_HOME,
    shell: "bash",
    signinDir: signin,
  });
  assert.ok(
    create.includes(`type=bind,source=${signin},target=/run/signin`),
    "the bot's sign-in folder is mounted, outside its workspace",
  );

  // Running and up to date, as Podman reports it (localhost/ image, its own mount form, our label): nothing to do
  // but check. A second bot gets a container of its own.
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

  // One made before the sign-in mount (an older layout) is replaced too.
  const again = fake.containers.get(name);
  assert.ok(again);
  again.layout = "1";
  fake.calls.length = 0;
  await computers.ensure("gamma");
  assert.deepEqual(fake.verbs(), ["container inspect", "rm", "create", "start"]);
  assert.equal(fake.containers.get(name)?.image, IMAGE);
  assert.equal(fake.containers.get(name)?.label, workspaceDir);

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
    { running: true, image: "img", mountSource: "/x", workspace: "", layout: "" },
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

test("containers: an unreadable inspect or a leftover name doesn't block a bot; Stop ends a long setup", async () => {
  const { fake, computers } = setup();
  await computers.ensure("eps");
  fake.garbledInspect = true;
  fake.calls.length = 0;
  await computers.ensure("eps");
  assert.deepEqual(fake.verbs(), ["container inspect", "rm", "create", "start"], "replaced, not a name conflict");
  fake.garbledInspect = false;

  // A first build that takes long: Stop ends the run's wait; the build goes on and the next run uses it.
  const slow = new FakeRuntime();
  let finishBuild: () => void = () => {};
  const built = new Promise<void>((r) => {
    finishBuild = r;
  });
  const run = slow.run;
  slow.run = async (args) => {
    if (args[0] === "build") await built;
    return run(args);
  };
  const waiting = new ContainerComputers(
    join(TMP, "data2"),
    new ContainerCli({ command: "podman", run: slow.run }),
    DOCKERFILE_DIR,
  );
  const stop = new AbortController();
  const first = waiting.ensure("zeta", stop.signal);
  stop.abort();
  await assert.rejects(first, /Stopped/);
  finishBuild();
  const next = await waiting.ensure("zeta");
  assert.ok(next.sandbox);
  assert.equal(slow.calls.filter((c) => c[0] === "build").length, 1, "built once");
});

test("containers: a bot can be deleted while the runtime is stopped", async () => {
  const { fake, computers } = setup();
  await computers.ensure("eta");
  fake.down = true;
  const warn = console.warn;
  console.warn = () => {};
  try {
    await computers.remove("eta");
  } finally {
    console.warn = warn;
  }
});

test("containers: image names compare without registry prefixes; a comma path is refused clearly", () => {
  assert.equal(normImage("localhost/smartyprompts-box:abc"), "smartyprompts-box:abc");
  assert.equal(normImage("docker.io/library/debian:bookworm"), "debian:bookworm");
  assert.equal(normImage("smartyprompts-box:abc"), "smartyprompts-box:abc");
  assert.throws(() => createArgs("a", "C:\\Users\\Smith, John\\data", IMAGE, undefined, "/s"), /comma/);
});

test("containers: commands run as the host user only where the runtime would leave root's files", () => {
  assert.equal(hostUser("podman", "linux"), undefined, "rootless Podman maps root to the user");
  assert.equal(hostUser("docker", "win32"), undefined, "Docker Desktop maps ownership itself");
  if (process.platform === "linux" && process.getuid?.() !== 0) {
    assert.match(hostUser("docker", "linux") ?? "", /^\d+:\d+$/);
  }
  assert.ok(createArgs("a", "/data/a", IMAGE, "1000:1000", "/s").join(" ").includes("--user 1000:1000"));
  assert.ok(!createArgs("a", "/data/a", IMAGE, undefined, "/s").includes("--user"));
});

test("desktop: published on 127.0.0.1 only, with its own password kept off the command line", async () => {
  const { fake, computers } = setup();
  await computers.ensure("desk");
  const create = fake.calls.find((c) => c[0] === "create") ?? [];
  assert.ok(create.join(" ").includes("-p 127.0.0.1::6080"), "reachable only from this computer");
  assert.ok(create.includes("VNC_PASSWORD") && !create.some((a) => a.startsWith("VNC_PASSWORD=")), "by name only");
  assert.ok(!create.includes("sleep"), "the image's own command (the desktop) runs");
  const password = fake.containers.get(containerName("desk"))?.password ?? "";
  assert.match(password, /^[A-Za-z0-9]{8}$/);
  assert.deepEqual(await computers.desktop("desk"), { port: 41234, password });
});

test("desktop: a bot's computer reads absent, asleep or awake", async () => {
  const { fake, computers } = setup();
  assert.equal(await computers.status("zz"), "absent");
  await computers.ensure("zz");
  assert.equal(await computers.status("zz"), "awake");
  const c = fake.containers.get(containerName("zz"));
  assert.ok(c);
  c.running = false;
  assert.equal(await computers.status("zz"), "asleep");
  assert.equal(readPassword(JSON.stringify([{ Config: { Env: ["A=1", "VNC_PASSWORD=Ab3dEf7h"] } }])), "Ab3dEf7h");
  assert.equal(readPassword("[]"), undefined);
  assert.match(vncPassword(), /^[A-Za-z0-9]{8}$/);
});

test("desktop: the image tag follows every build input, and a status read never remakes a container", async () => {
  const dir = join(TMP, "tag-box");
  const { mkdirSync } = await import("node:fs");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "Dockerfile"), "FROM scratch\n");
  writeFileSync(join(dir, "desktop.sh"), "echo one\n");
  const before = imageTagOf(dir);
  writeFileSync(join(dir, "desktop.sh"), "echo two\n");
  assert.notEqual(imageTagOf(dir), before, "a changed script means a new image");

  const { fake, computers } = setup();
  await computers.ensure("info");
  const c = fake.containers.get(containerName("info"));
  assert.ok(c);
  c.layout = "1"; // out of date: only a wake or a run may replace it
  fake.calls.length = 0;
  assert.ok(await computers.desktopInfo("info"));
  assert.deepEqual(fake.verbs(), ["port", "container inspect"], "read only");
  c.running = false;
  assert.equal(await computers.desktopInfo("info"), undefined, "not running: no desktop");
});

test("desktop: waking waits, inside the container, until the desktop listens", async () => {
  const fake = new FakeRuntime();
  const waited: string[][] = [];
  const run = fake.run;
  fake.run = async (args, opts) => {
    if (args[0] === "exec") {
      waited.push([...args]);
      return { code: waited.length < 2 ? 1 : 0, stdout: "", stderr: "" };
    }
    return run(args, opts);
  };
  const computers = new ContainerComputers(
    join(TMP, "data-ready"),
    new ContainerCli({ command: "podman", run: fake.run }),
    DOCKERFILE_DIR,
  );
  await assert.rejects(computers.desktop("rdy"), /didn't start/, "not listening: a clear failure");
  assert.deepEqual(waited[0]?.slice(0, 2), ["exec", containerName("rdy")]);
  assert.ok(waited[0]?.join(" ").includes("/dev/tcp/127.0.0.1/6080"), "checked inside the container");
  assert.ok(await computers.desktop("rdy"), "listening: the desktop");
});
