// Runs on each bot's chosen sandbox (#170), offline: the gateway's shell and file tools in a cloud sandbox, the run
// place the registry gives (Boat emulator), and agent CLIs refused there with a plain message.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { BotRegistry } from "../src/bots.ts";
import { LocalFolderComputers } from "../src/computer.ts";
import { Gateway } from "../src/gateway.ts";
import type { ProviderRegistry } from "../src/providers/index.ts";
import { BoatBackend } from "../src/sandbox/boat.ts";
import { LocalSandboxProvider } from "../src/sandbox/local.ts";
import { SandboxRegistry, sandboxKeyAccount } from "../src/sandbox/registry.ts";
import { RemoteSandboxProvider, SandboxIds } from "../src/sandbox/remote.ts";
import { WorkspaceStore } from "../src/sandbox/workspaces.ts";
import { MemorySecretStore } from "../src/secrets.ts";
import { editFileTool, listFilesTool, readFileTool, searchFilesTool, writeFileTool } from "../src/tools/files.ts";
import { shellTool } from "../src/tools/shell.ts";
import type { ToolContext } from "../src/tools/types.ts";
import { TranscriptStore } from "../src/transcript.ts";
import type { AgentProvider, ProviderId, RunRemote, RunRequest } from "../src/types.ts";
import { startBoatEmulator } from "./emulators/boat/server.ts";

const KEY = "boat_runs_key_321";
const emu = await startBoatEmulator({ key: KEY });
const dirs: string[] = [];
after(async () => {
  await emu.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "sandbox-runs-"));
  dirs.push(d);
  return d;
};

/** A cloud sandbox in memory: files in a map, and commands that answer with what they were given. */
function memoryRemote() {
  const files = new Map<string, Uint8Array>();
  const ran: { argv: readonly string[]; env?: Readonly<Record<string, string>> }[] = [];
  const remote: RunRemote = {
    label: "Test cloud",
    async exec(argv, opts, out) {
      ran.push({ argv, ...(opts.env ? { env: opts.env } : {}) });
      out.stdout(`ran ${argv.at(-1)} with ${opts.env?.TOKEN ?? "nothing"}\n`);
      return { exitCode: 3, timedOut: false, aborted: false };
    },
    async read(path) {
      const f = files.get(path);
      if (!f) throw new Error(`No such file: ${path}`);
      return f;
    },
    async write(path, data) {
      files.set(path, data);
    },
    async list(path) {
      const prefix = path ? `${path}/` : "";
      const seen = new Map<string, { name: string; kind: "file" | "dir"; size: number }>();
      for (const [p, data] of files) {
        if (!p.startsWith(prefix)) continue;
        const [name = "", ...rest] = p.slice(prefix.length).split("/");
        seen.set(name, { name, kind: rest.length ? "dir" : "file", size: rest.length ? 0 : data.length });
      }
      return [...seen.values()];
    },
  };
  return { remote, files, ran };
}

test("tools in a cloud sandbox: shell and files go through it, never the host folder", async () => {
  const host = tempDir();
  const { remote, files, ran } = memoryRemote();
  const ctx: ToolContext = {
    workspaceDir: host,
    remote,
    signal: AbortSignal.timeout(5000),
    secrets: () => ({ TOKEN: "s3cret-value" }),
  };
  const sh = await shellTool().run({ command: "echo hi" }, ctx);
  assert.deepEqual(ran[0]?.argv, ["bash", "-lc", "echo hi"]);
  assert.equal(ran[0]?.env?.TOKEN, "s3cret-value");
  assert.equal(sh.ok, false);
  assert.match(sh.output, /^Exit code 3\n/);
  assert.ok(!sh.output.includes("s3cret-value"), "secrets are cut out of the output");

  assert.equal((await writeFileTool.run({ path: "notes/a.md", content: "alpha\nbeta" }, ctx)).ok, true);
  assert.equal(new TextDecoder().decode(files.get("notes/a.md")), "alpha\nbeta");
  assert.equal((await readFileTool.run({ path: "notes/a.md", start_line: 2 }, ctx)).output, "beta");
  assert.equal((await editFileTool.run({ path: "./notes/a.md", old_text: "beta", new_text: "gamma" }, ctx)).ok, true);
  await writeFileTool.run({ path: "top.txt", content: "gamma too" }, ctx);
  assert.equal((await listFilesTool.run({ pattern: "**/*.md" }, ctx)).output, "notes/a.md");
  assert.equal((await listFilesTool.run({}, ctx)).output, "notes/a.md\ntop.txt");
  assert.equal(
    (await searchFilesTool.run({ pattern: "gamma" }, ctx)).output,
    "notes/a.md:2: gamma\ntop.txt:1: gamma too",
  );
  await assert.rejects(readFileTool.run({ path: "../etc/passwd" }, ctx), /outside the workspace/);
  await assert.rejects(writeFileTool.run({ path: "/etc/x", content: "" }, ctx), /outside the workspace/);
});

function registry() {
  const dataDir = tempDir();
  const secrets = new MemorySecretStore();
  const store = new WorkspaceStore(dataDir);
  const boat = new RemoteSandboxProvider(
    new BoatBackend({ apiKey: () => secrets.get(sandboxKeyAccount("boat")), baseUrl: emu.url, pollMs: 10 }),
    new SandboxIds(dataDir),
  );
  const reg = new SandboxRegistry({ dataDir, secrets, store, providers: [new LocalSandboxProvider(store), boat] });
  reg.setKey("boat", KEY);
  return { reg, store, dataDir };
}

test("run place: the local folder is the store's folder; a Boat sandbox works there and copies back", async () => {
  const { reg, store } = registry();
  const local = await reg.placeFor("ivy", AbortSignal.timeout(5000));
  assert.equal(local?.workspaceDir, store.dirOf("ivy"));
  assert.equal(local?.remote, undefined);
  assert.equal(reg.isCloud("ivy"), false);

  mkdirSync(store.dirOf("ivy"), { recursive: true });
  writeFileSync(join(store.dirOf("ivy"), "start.txt"), "from the folder");
  await reg.choose("ivy", "boat", AbortSignal.timeout(20_000));
  assert.equal(reg.isCloud("ivy"), true);
  const place = await reg.placeFor("ivy", AbortSignal.timeout(20_000));
  const remote = place?.remote;
  assert.ok(place && remote);
  assert.equal(new TextDecoder().decode(await remote.read("start.txt", AbortSignal.timeout(5000))), "from the folder");
  await remote.write("made/there.txt", new TextEncoder().encode("in the cloud"), AbortSignal.timeout(5000));
  await place.done(AbortSignal.timeout(20_000));
  assert.equal(readFileSync(join(store.dirOf("ivy"), "made", "there.txt"), "utf8"), "in the cloud");
});

/** A provider that records what it was given and finishes. */
function recorder(id: ProviderId, label: string) {
  const seen: RunRequest[] = [];
  const provider: AgentProvider = {
    id,
    info: () => ({ label, local: false, configured: true }),
    async run(req) {
      seen.push(req);
      return { status: "finished" };
    },
  };
  return { provider, seen };
}

test("gateway: runs get the bot's cloud sandbox; agent CLIs are refused there plainly", async () => {
  const { reg, dataDir } = registry();
  const bots = new BotRegistry(dataDir, [
    { id: "kai", name: "Kai", provider: "openai", avatar: { shape: "circle", color: "amber" } },
    { id: "cli", name: "Cli", provider: "claude", avatar: { shape: "circle", color: "amber" } },
  ]);
  const transcripts = new TranscriptStore(dataDir);
  const loop = recorder("openai", "OpenAI");
  const claude = recorder("claude", "Claude");
  const providers: ProviderRegistry = new Map<ProviderId, AgentProvider>([
    ["openai", loop.provider],
    ["claude", claude.provider],
  ]);
  const gateway = new Gateway(bots, transcripts, providers, new LocalFolderComputers(dataDir));
  gateway.useSandboxes(reg);

  await reg.choose("kai", "boat", AbortSignal.timeout(20_000));
  await (await gateway.sendMessage("kai", "hello")).done;
  assert.equal(loop.seen[0]?.remote?.label, "Boat");
  assert.equal(loop.seen[0]?.sandbox, undefined);

  await reg.choose("cli", "boat", AbortSignal.timeout(20_000));
  await (await gateway.sendMessage("cli", "hello")).done;
  assert.equal(claude.seen.length, 0);
  const error = transcripts
    .list("cli")
    .map((e) => e.body)
    .find((b) => b.kind === "error");
  assert.deepEqual(error, {
    kind: "error",
    message:
      "Claude can't run in a cloud sandbox. Choose Docker or this computer's folder for this bot, or pick another model.",
  });

  // Back on the local folder, the CLI runs there.
  await reg.choose("cli", "local", AbortSignal.timeout(20_000));
  await (await gateway.sendMessage("cli", "again")).done;
  assert.equal(claude.seen[0]?.remote, undefined);
});
