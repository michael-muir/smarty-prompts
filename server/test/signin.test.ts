// Sharing the user's Codex and Cursor sign-in with a bot's container (#102): copied in when newer, a refresh written
// back to the user's file in place, removed for a bot on another provider, and found where each OS keeps it.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { botSigninFile, clearSignins, hostSigninFile, signinIn, signinOut } from "../src/container/signin.ts";

const TMP = mkdtempSync(join(tmpdir(), "signin-test-"));
after(() => rmSync(TMP, { recursive: true, force: true }));

/** Sets a file's modified time, in seconds from now. */
const age = (file: string, seconds: number) => {
  const t = Date.now() / 1000 + seconds;
  utimesSync(file, t, t);
};

test("sign-in: the user's file is found where each CLI keeps it on each OS", () => {
  const home = join("u", "me");
  assert.equal(hostSigninFile("codex", {}, "win32", home), join(home, ".codex", "auth.json"));
  assert.equal(hostSigninFile("codex", { CODEX_HOME: "ch" }, "linux", home), join("ch", "auth.json"));
  assert.equal(hostSigninFile("cursor", { APPDATA: "ad" }, "win32", home), join("ad", "Cursor", "auth.json"));
  assert.equal(hostSigninFile("cursor", {}, "darwin", home), join(home, ".cursor", "auth.json"));
  assert.equal(hostSigninFile("cursor", {}, "linux", home), join(home, ".config", "cursor", "auth.json"));
  assert.equal(hostSigninFile("cursor", { XDG_CONFIG_HOME: "x" }, "linux", home), join("x", "cursor", "auth.json"));
});

test("sign-in: copied into the bot's folder when missing or older, not otherwise", () => {
  const host = join(TMP, "host-codex.json");
  const dir = join(TMP, "bot-a");
  assert.equal(signinIn(dir, "codex", host), false, "not signed in: nothing to copy");
  writeFileSync(host, "v1");
  age(host, -100);
  assert.equal(signinIn(dir, "codex", host), true);
  const copy = botSigninFile(dir, "codex");
  assert.equal(readFileSync(copy, "utf8"), "v1");
  assert.equal(copy, join(dir, "codex", "auth.json"));

  // The bot's copy is newer (it refreshed): left alone.
  writeFileSync(copy, "bot-refreshed");
  signinIn(dir, "codex", host);
  assert.equal(readFileSync(copy, "utf8"), "bot-refreshed");

  // The user signed in again since: the bot gets the new one.
  writeFileSync(host, "v2");
  age(host, 100);
  signinIn(dir, "codex", host);
  assert.equal(readFileSync(copy, "utf8"), "v2");
});

test("sign-in: a refresh in the container goes back to the user's file, written in place", () => {
  const host = join(TMP, "host-cursor.json");
  const dir = join(TMP, "bot-b");
  writeFileSync(host, "old");
  age(host, -100);
  signinIn(dir, "cursor", host);
  const copy = botSigninFile(dir, "cursor");
  assert.equal(copy, join(dir, "xdg", "cursor", "auth.json"));
  assert.equal(signinOut(dir, "cursor", host), false, "unchanged: nothing written");

  const before = statSync(host).ino;
  writeFileSync(copy, "rotated");
  age(copy, 50);
  assert.equal(signinOut(dir, "cursor", host), true);
  assert.equal(readFileSync(host, "utf8"), "rotated");
  if (before !== 0) assert.equal(statSync(host).ino, before, "the same file, not replaced");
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
