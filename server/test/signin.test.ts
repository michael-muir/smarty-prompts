// Sharing the user's Codex and Cursor sign-in with a bot's container (#102): copied in when the user's changed, a
// refresh written back in place only when it's the same account, never overwritten before that, removed for other
// providers, planted config cleaned away, and runs of one CLI taking turns.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  accountOf,
  botSigninFile,
  CODEX_KEEPS,
  CURSOR_KEEPS,
  clearSignins,
  hostSigninFile,
  keepOnly,
  oneAtATime,
  signinIn,
  signinOut,
} from "../src/container/signin.ts";

const TMP = mkdtempSync(join(tmpdir(), "signin-test-"));
after(() => rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const jwt = (claims: Record<string, unknown>) => `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;
const codexAuth = (account: string, sub: string, refresh: string) =>
  JSON.stringify({ tokens: { account_id: account, id_token: jwt({ sub }), refresh_token: refresh } });
const cursorAuth = (sub: string, refresh: string) =>
  JSON.stringify({ accessToken: jwt({ sub }), refreshToken: refresh });

test("sign-in: the user's file is found where each CLI keeps it on each OS", () => {
  const home = join("u", "me");
  assert.equal(hostSigninFile("codex", {}, "win32", home), join(home, ".codex", "auth.json"));
  assert.equal(hostSigninFile("codex", { CODEX_HOME: "ch" }, "linux", home), join("ch", "auth.json"));
  assert.equal(hostSigninFile("cursor", { APPDATA: "ad" }, "win32", home), join("ad", "Cursor", "auth.json"));
  assert.equal(hostSigninFile("cursor", {}, "darwin", home), join(home, ".cursor", "auth.json"));
  assert.equal(hostSigninFile("cursor", {}, "linux", home), join(home, ".config", "cursor", "auth.json"));
});

test("sign-in: the account a file is for; anything else isn't a sign-in", () => {
  assert.equal(accountOf("codex", codexAuth("acc", "user-1", "r")), "acc/user-1");
  assert.equal(accountOf("cursor", cursorAuth("user-2", "r")), "user-2");
  assert.equal(accountOf("codex", "not json"), undefined);
  assert.equal(accountOf("codex", JSON.stringify({ tokens: {} })), undefined);
  assert.equal(accountOf("cursor", JSON.stringify({ accessToken: "garbage", refreshToken: "r" })), undefined);
});

test("sign-in: copied in when the user's changed; a bot's refresh isn't overwritten before it goes back", () => {
  const host = join(TMP, "host-codex.json");
  const dir = join(TMP, "bot-a");
  assert.equal(signinIn(dir, "codex", host), false, "not signed in: nothing to copy");
  writeFileSync(host, codexAuth("acc", "u", "r1"));
  assert.equal(signinIn(dir, "codex", host), true);
  const copy = botSigninFile(dir, "codex");
  assert.equal(readFileSync(copy, "utf8"), codexAuth("acc", "u", "r1"));

  // The user signed in again: the bot's untouched copy follows.
  writeFileSync(host, codexAuth("acc", "u", "r2"));
  signinIn(dir, "codex", host);
  assert.match(readFileSync(copy, "utf8"), /r2/);

  // The bot's CLI refreshed: its copy isn't overwritten, whatever the file times say, and goes back after the run.
  writeFileSync(copy, codexAuth("acc", "u", "r3-bot"));
  signinIn(dir, "codex", host);
  assert.match(readFileSync(copy, "utf8"), /r3-bot/);
  const before = statSync(host).ino;
  assert.equal(signinOut(dir, "codex", host), true);
  assert.match(readFileSync(host, "utf8"), /r3-bot/);
  if (before !== 0) assert.equal(statSync(host).ino, before, "the same file, written in place");
  assert.equal(signinOut(dir, "codex", host), false, "once");
});

test("sign-in: nothing a bot writes in place of its copy can replace the user's login", () => {
  const host = join(TMP, "host-cursor.json");
  const dir = join(TMP, "bot-b");
  writeFileSync(host, cursorAuth("me", "r1"));
  signinIn(dir, "cursor", host);
  const copy = botSigninFile(dir, "cursor");
  const warn = console.warn;
  console.warn = () => {};
  try {
    for (const planted of ["garbage", cursorAuth("attacker", "evil"), JSON.stringify({ accessToken: jwt({}) })]) {
      writeFileSync(copy, planted);
      assert.equal(signinOut(dir, "cursor", host), false, planted);
      assert.equal(readFileSync(host, "utf8"), cursorAuth("me", "r1"), "the user's file is untouched");
    }
  } finally {
    console.warn = warn;
  }
});

test("sign-in: a bot on another provider keeps no copy", () => {
  const dir = join(TMP, "bot-c");
  for (const p of ["codex", "cursor"] as const) {
    mkdirSync(join(botSigninFile(dir, p), ".."), { recursive: true });
    writeFileSync(botSigninFile(dir, p), "x");
  }
  clearSignins(dir, "codex");
  assert.ok(existsSync(botSigninFile(dir, "codex")), "the one it runs stays");
  assert.equal(existsSync(botSigninFile(dir, "cursor")), false);
  clearSignins(dir, "claude");
  assert.equal(existsSync(botSigninFile(dir, "codex")), false);
});

test("sign-in: config a bot planted in a CLI's folder is gone before the CLI starts", () => {
  const codex = join(TMP, "clean", "codex");
  mkdirSync(join(codex, "sessions"), { recursive: true });
  for (const f of ["auth.json", "config.toml", "AGENTS.md", "state_5.sqlite", "hooks.json"])
    writeFileSync(join(codex, f), "x");
  mkdirSync(join(codex, "rules"));
  keepOnly(codex, CODEX_KEEPS);
  assert.deepEqual(
    ["auth.json", "config.toml", "AGENTS.md", "state_5.sqlite", "hooks.json", "rules", "sessions"].filter((f) =>
      existsSync(join(codex, f)),
    ),
    ["auth.json", "state_5.sqlite", "sessions"],
  );
  const cursor = join(TMP, "clean", "cursor");
  mkdirSync(join(cursor, "acp-sessions"), { recursive: true });
  for (const f of ["acp-config.json", "cli-config.json", "mcp.json", "hooks.json"]) writeFileSync(join(cursor, f), "x");
  keepOnly(cursor, CURSOR_KEEPS);
  assert.deepEqual(
    ["acp-sessions", "acp-config.json", "cli-config.json", "mcp.json", "hooks.json"].filter((f) =>
      existsSync(join(cursor, f)),
    ),
    ["acp-sessions", "acp-config.json"],
  );
});

test("sign-in: one CLI's container runs take turns; a run stopped while waiting never starts", async () => {
  const order: string[] = [];
  let release: () => void = () => {};
  const first = oneAtATime(
    "codex",
    new AbortController().signal,
    async () => {
      order.push("a start");
      await new Promise<void>((r) => {
        release = r;
      });
      order.push("a end");
      return "a";
    },
    () => "a stopped",
  );
  const second = oneAtATime(
    "codex",
    new AbortController().signal,
    async () => (order.push("b"), "b"),
    () => "b stopped",
  );
  const stop = new AbortController();
  const third = oneAtATime(
    "codex",
    stop.signal,
    async () => (order.push("c"), "c"),
    () => "c stopped",
  );
  await new Promise((r) => setImmediate(r));
  stop.abort();
  assert.equal(await third, "c stopped", "Stop ends the wait at once");
  release();
  assert.deepEqual([await first, await second], ["a", "b"]);
  assert.deepEqual(order, ["a start", "a end", "b"], "b waited for a; c never ran");
});
