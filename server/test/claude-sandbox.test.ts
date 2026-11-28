// Claude in the bot's container (#101): the SDK's spawn hook runs Claude Code there with only what it needs, old
// sessions move in once, labels read from the container's paths, and the image's Claude Code matches the SDK.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { ClaudeProvider, summarizeTool } from "../src/providers/claude.ts";
import { claudeSpawner, containerEnv, moveSessionIn, projectDir } from "../src/providers/claude-sandbox.ts";
import type { SandboxRef } from "../src/types.ts";

const TMP = mkdtempSync(join(tmpdir(), "claude-sandbox-"));
after(() => rmSync(TMP, { recursive: true, force: true }));
const HOME = "/home/box";

test("claude in a container: only its key, API address, the SDK's own variables and its home go in", () => {
  const env = containerEnv(
    {
      ANTHROPIC_API_KEY: "sk-x",
      ANTHROPIC_BASE_URL: "https://api.example",
      CLAUDE_CODE_SDK_READS_SESSION_STATE: "1",
      CLAUDE_AGENT_SDK_VERSION: "0.3",
      BUN_ENABLE_CRASH_REPORTING: "0",
      PATH: "C:\\Windows",
      USERPROFILE: "C:\\Users\\me",
      GATEWAY_TOKEN: undefined,
    },
    HOME,
  );
  assert.deepEqual(Object.keys(env).sort(), [
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_BASE_URL",
    "BUN_ENABLE_CRASH_REPORTING",
    "CLAUDE_AGENT_SDK_VERSION",
    "CLAUDE_CODE_SDK_READS_SESSION_STATE",
    "HOME",
  ]);
  assert.equal(env.HOME, HOME);
});

test("claude in a container: the spawn hook runs claude there, with the SDK's flags and no key on the command line", async () => {
  // A fake CLI that answers `exec` by printing its arguments and the key it can see, then exits.
  const fake = join(TMP, "fake-cli.mjs");
  writeFileSync(
    fake,
    'process.stdout.write(JSON.stringify({ args: process.argv.slice(2), key: process.env.ANTHROPIC_API_KEY ?? null, path: process.env.PATH ?? null }) + "\\n");\n',
  );
  const sandbox: SandboxRef = {
    cli: process.execPath,
    cliArgs: [fake],
    container: "smartyprompts-c",
    home: HOME,
    shell: "bash",
  };
  const workspace = join(TMP, "ws");
  const spawn = claudeSpawner(sandbox, workspace);
  const proc = spawn({
    command: "C:\\sdk\\claude.exe",
    args: ["--output-format", "stream-json", "--add-dir", workspace],
    cwd: workspace,
    env: { ANTHROPIC_API_KEY: "sk-secret", PATH: "C:\\Windows" },
    signal: new AbortController().signal,
  });
  let out = "";
  proc.stdout.setEncoding("utf8");
  proc.stdout.on("data", (c: string) => {
    out += c;
  });
  await new Promise<void>((resolve) => proc.on("exit", () => resolve()));
  const printed = JSON.parse(out.trim()) as { args: string[]; key: string | null; path: string | null };
  assert.deepEqual(printed.args.slice(0, 4), ["exec", "-i", "-w", HOME]);
  assert.deepEqual(printed.args.slice(-6), [
    "smartyprompts-c",
    "claude",
    "--output-format",
    "stream-json",
    "--add-dir",
    HOME,
  ]);
  assert.ok(printed.args.includes("ANTHROPIC_API_KEY"), "the key by name");
  assert.ok(!printed.args.join(" ").includes("sk-secret"), "never its value");
  assert.equal(printed.key, "sk-secret", "the value reaches the runtime through its environment");
  assert.ok(!printed.args.includes("PATH"), "the host's PATH isn't passed in");
});

test("claude in a container: the provider uses the spawn hook only when the bot has a container", async () => {
  const seen: Options[] = [];
  const query = async function* ({ options }: { prompt: string; options: Options }): AsyncIterable<SDKMessage> {
    seen.push(options);
    yield {
      type: "result",
      subtype: "success",
      result: "",
      total_cost_usd: 0,
      is_error: false,
    } as unknown as SDKMessage;
  };
  const provider = new ClaudeProvider(query, () => "k");
  const base = {
    botId: "b",
    botName: "B",
    prompt: "hi",
    workspaceDir: TMP,
    instructions: "",
    signal: new AbortController().signal,
  };
  const cb = { emit: () => {}, requestApproval: async () => ({ allow: true }) as const };
  await provider.run(base, cb);
  await provider.run({ ...base, sandbox: { cli: "podman", container: "c", home: HOME, shell: "bash" } }, cb);
  assert.equal(seen[0]?.spawnClaudeCodeProcess, undefined, "a plain folder: Claude Code on this computer");
  assert.equal(typeof seen[1]?.spawnClaudeCodeProcess, "function", "a container: Claude Code in it");
});

test("claude in a container: a session from before moves into the workspace once, and nothing else", () => {
  const claudeHome = join(TMP, "user-claude");
  const workspace = join(TMP, "bots", "a", "computer");
  const src = join(claudeHome, "projects", projectDir(workspace));
  mkdirSync(join(src, "sess-1"), { recursive: true });
  writeFileSync(join(src, "sess-1.jsonl"), "{}\n");
  writeFileSync(join(src, "sess-1", "sub.jsonl"), "{}\n");
  writeFileSync(join(src, "other.jsonl"), "{}\n");
  assert.equal(
    projectDir("C:\\Users\\me\\bots\\a\\computer"),
    "C--Users-me-bots-a-computer",
    "as Claude Code names it",
  );

  assert.equal(moveSessionIn(workspace, "sess-1", HOME, claudeHome), true);
  const dest = join(workspace, ".claude", "projects", "-home-box");
  assert.equal(readFileSync(join(dest, "sess-1.jsonl"), "utf8"), "{}\n");
  assert.ok(existsSync(join(dest, "sess-1", "sub.jsonl")), "its folder too");
  assert.equal(existsSync(join(dest, "other.jsonl")), false, "only that session");
  assert.equal(moveSessionIn(workspace, "sess-1", HOME, claudeHome), false, "once");
  assert.equal(moveSessionIn(workspace, "missing", HOME, claudeHome), false);
  assert.equal(moveSessionIn(workspace, "../x", HOME, claudeHome), false, "an odd id is ignored");
});

test("claude in a container: status labels read container paths as the workspace's", () => {
  const sandbox: SandboxRef = { cli: "podman", container: "c", home: HOME, shell: "bash" };
  const where = { workspaceDir: TMP, sandbox };
  assert.equal(summarizeTool("Read", { file_path: "/home/box/notes.md" }, where), "Reading notes.md");
  assert.equal(
    summarizeTool("Write", { file_path: "/etc/hosts" }, where),
    "Writing /etc/hosts",
    "elsewhere in the container: as written",
  );
  assert.equal(summarizeTool("Read", { file_path: "notes.md" }, TMP), "Reading notes.md", "no container: as before");
});

test("claude in a container: the image's Claude Code is the SDK's version", () => {
  const dockerfile = readFileSync(new URL("../../container/box/Dockerfile", import.meta.url), "utf8");
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    dependencies: Record<string, string>;
  };
  const inImage = /ARG CLAUDE_SDK_VERSION=([\d.]+)/.exec(dockerfile)?.[1];
  assert.equal(
    inImage,
    pkg.dependencies["@anthropic-ai/claude-agent-sdk"],
    "update container/box/Dockerfile with the SDK",
  );
});
