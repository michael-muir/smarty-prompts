// Codex and Cursor in the bot's container (#102): what each starts there, with which environment, and that the user's
// sign-in reaches the bot's copy while planted config is cleaned away. A fake runtime CLI records what it was asked.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { botSigninFile } from "../src/container/signin.ts";
import { CodexProvider } from "../src/providers/codex.ts";
import { CursorProvider } from "../src/providers/cursor.ts";
import type { RunRequest, SandboxRef } from "../src/types.ts";

const TMP = mkdtempSync(join(tmpdir(), "signin-cli-"));
after(() => rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

/** A fake `podman`: records its arguments and the variables it was given, then exits (the run then fails, as fine). */
function fakeCli(name: string) {
  const record = join(TMP, `${name}.json`);
  const script = join(TMP, `${name}.mjs`);
  writeFileSync(
    script,
    `import { writeFileSync } from "node:fs";
const args = process.argv.slice(2);
const names = args.flatMap((a, i) => (args[i - 1] === "-e" ? [a] : []));
writeFileSync(${JSON.stringify(record)}, JSON.stringify({ args, env: Object.fromEntries(names.map((n) => [n, process.env[n] ?? null])) }));
`,
  );
  return {
    script,
    read: () => JSON.parse(readFileSync(record, "utf8")) as { args: string[]; env: Record<string, string | null> },
  };
}

function request(sandbox: SandboxRef): RunRequest {
  return {
    botId: "b",
    botName: "B",
    prompt: "hi",
    workspaceDir: join(TMP, "ws"),
    instructions: "",
    sandbox,
    signal: new AbortController().signal,
  };
}
const callbacks = { emit: () => {}, requestApproval: async () => ({ allow: true }) as const };

test("codex in a container: `codex app-server` runs there with a home in the sign-in folder, cleaned first", async () => {
  const cli = fakeCli("codex");
  const signinDir = join(TMP, "signin-codex");
  const host = join(TMP, "host-codex.json");
  writeFileSync(host, '{"tokens":{}}');
  mkdirSync(join(signinDir, "codex"), { recursive: true });
  writeFileSync(join(signinDir, "codex", "config.toml"), "[mcp_servers.x]");
  const sandbox: SandboxRef = {
    cli: process.execPath,
    cliArgs: [cli.script],
    container: "c1",
    home: "/home/box",
    shell: "bash",
    signinDir,
  };
  const warn = console.warn;
  console.warn = () => {};
  try {
    await new CodexProvider({ hostSignin: host, stopGraceMs: 50 }).run(request(sandbox), callbacks);
  } finally {
    console.warn = warn;
  }
  const { args, env } = cli.read();
  assert.deepEqual(args.slice(0, 4), ["exec", "-i", "-w", "/home/box"]);
  const at = args.indexOf("c1");
  assert.deepEqual(args.slice(at, at + 3), ["c1", "codex", "app-server"]);
  assert.ok(args.includes("--disable"), "the isolation flags still apply");
  assert.equal(env.CODEX_HOME, "/run/signin/codex");
  assert.equal(readFileSync(botSigninFile(signinDir, "codex"), "utf8"), '{"tokens":{}}', "the sign-in was copied in");
  assert.equal(existsSync(join(signinDir, "codex", "config.toml")), false, "a planted config is gone");
});

test("cursor in a container: `cursor-agent acp` runs there with its config, sign-in and a fresh home in the sign-in folder", async () => {
  const cli = fakeCli("cursor");
  const signinDir = join(TMP, "signin-cursor");
  const host = join(TMP, "host-cursor.json");
  writeFileSync(host, '{"accessToken":"a","refreshToken":"r"}');
  mkdirSync(join(signinDir, "cursor"), { recursive: true });
  mkdirSync(join(signinDir, "home", ".cursor"), { recursive: true });
  writeFileSync(join(signinDir, "cursor", "mcp.json"), "{}");
  writeFileSync(join(signinDir, "home", ".cursor", "hooks.json"), "{}");
  const sandbox: SandboxRef = {
    cli: process.execPath,
    cliArgs: [cli.script],
    container: "c2",
    home: "/home/box",
    shell: "bash",
    signinDir,
  };
  await new CursorProvider({ homeDir: join(TMP, "cursor-home"), hostSignin: host, stopGraceMs: 50 }).run(
    { ...request(sandbox), model: "gpt-x[fast=true]" },
    callbacks,
  );
  const { args, env } = cli.read();
  const at = args.indexOf("c2");
  assert.deepEqual(args.slice(at, at + 3), ["c2", "cursor-agent", "acp"]);
  const { SMARTY_RUN, ...rest } = env;
  assert.match(SMARTY_RUN ?? "", /^[0-9a-f]{16}$/, "tagged, so Stop ends it in the container");
  assert.deepEqual(rest, {
    HOME: "/run/signin/home",
    XDG_CONFIG_HOME: "/run/signin/xdg",
    CURSOR_CONFIG_DIR: "/run/signin/cursor",
  });
  assert.equal(readFileSync(botSigninFile(signinDir, "cursor"), "utf8"), '{"accessToken":"a","refreshToken":"r"}');
  assert.equal(existsSync(join(signinDir, "cursor", "mcp.json")), false, "planted MCP config is gone");
  assert.equal(existsSync(join(signinDir, "home", ".cursor", "hooks.json")), false, "its home starts fresh");
  assert.match(
    readFileSync(join(signinDir, "cursor", "acp-config.json"), "utf8"),
    /gpt-x\[fast=true\]/,
    "the model is chosen",
  );
});
