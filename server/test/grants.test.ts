// Standing grants for local actions (#31): the decision for an action (off, never over allow, deny by default), how
// commands and paths match, the rules file, and what a card suggests and Settings shows.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { decide, GRANTS_FILE, GrantStore, NO_GRANTS } from "../src/local/grants.ts";
import {
  absoluteOn,
  commandFits,
  describeAction,
  describeRule,
  isLocalAction,
  suggestRule,
} from "../src/local/rules.ts";
import type { LocalAction, LocalGrants, LocalRule } from "../src/types.ts";

const HOME = process.platform === "win32" ? "C:\\Users\\me" : "/home/me";
const place = { home: HOME, platform: process.platform };
const PROJECTS = join(HOME, "Projects");

const rule = (r: Partial<LocalRule> & Pick<LocalRule, "kind" | "decision">): LocalRule => ({
  id: r.id ?? `${r.kind}-${r.decision}-${r.match ?? "any"}-${r.botId ?? "*"}`,
  botId: r.botId ?? "*",
  createdAt: "2026-11-29T00:00:00.000Z",
  ...r,
});
const grants = (...rules: LocalRule[]): LocalGrants => ({ execution: "ask", rules });
const exec = (command: string): LocalAction => ({ kind: "exec", command });
const list = (path: string): LocalAction => ({ kind: "tool", name: "list", input: { path } });

test("grants: with no rules every action asks; off refuses everything", () => {
  assert.deepEqual(decide(NO_GRANTS, "nova", exec("git status"), place), { decision: "ask" });
  const allowAll = rule({ kind: "exec", decision: "allow" });
  assert.deepEqual(decide({ execution: "off", rules: [allowAll] }, "nova", exec("ls"), place), {
    decision: "refused",
    why: "off",
  });
});

test("grants: never beats allow; rules are for one bot or every bot, and one kind", () => {
  const allowGit = rule({ kind: "exec", match: "git *", decision: "allow", botId: "nova" });
  const neverPush = rule({ kind: "exec", match: "git push *", decision: "refused" });
  const g = grants(allowGit, neverPush);
  assert.deepEqual(decide(g, "nova", exec("git status"), place), { decision: "allow", rule: allowGit.id });
  assert.deepEqual(decide(g, "nova", exec("git push origin main"), place), { decision: "refused", why: "rule" });
  assert.deepEqual(decide(g, "other", exec("git status"), place), { decision: "ask" }, "another bot");
  assert.deepEqual(decide(g, "nova", list("."), place), { decision: "ask" }, "another kind");
});

test("grants: commands match exactly, or by a prefix ending in ' *'", () => {
  assert.equal(commandFits("git *", "git status"), true);
  assert.equal(commandFits("git *", "git"), true);
  assert.equal(commandFits("git *", "gitk"), false);
  assert.equal(commandFits("git status", "git status "), true);
  assert.equal(commandFits("git status", "git status --short"), false);
});

test("grants: paths match inside the rule's folder, relative ones from home, case-blind where the OS is", () => {
  const inProjects = rule({ kind: "list", match: PROJECTS, decision: "allow" });
  const g = grants(inProjects);
  assert.equal(decide(g, "nova", list(join(PROJECTS, "site")), place).decision, "allow");
  assert.equal(decide(g, "nova", list("Projects"), place).decision, "allow", "relative to home");
  assert.equal(decide(g, "nova", list("~/Projects/x"), place).decision, "allow");
  assert.equal(decide(g, "nova", list(join(HOME, "ProjectsOld")), place).decision, "ask", "a sibling isn't inside");
  assert.equal(decide(g, "nova", list(join(PROJECTS, "..", "secret")), place).decision, "ask");
  const upper = list(PROJECTS.toUpperCase());
  const caseBlind = process.platform === "win32" || process.platform === "darwin";
  assert.equal(decide(g, "nova", upper, place).decision, caseBlind ? "allow" : "ask");
  const open: LocalAction = { kind: "tool", name: "open", input: { path: "https://example.com" } };
  assert.equal(
    decide(grants(rule({ kind: "open", match: PROJECTS, decision: "allow" })), "nova", open, place).decision,
    "ask",
  );
});

test("grants: the store adds once, removes, switches off, and reads a damaged file as no rules", () => {
  const dir = mkdtempSync(join(tmpdir(), "grants-test-"));
  try {
    const store = new GrantStore(dir);
    assert.deepEqual(store.read(), NO_GRANTS);
    const a = store.add({ botId: "nova", kind: "exec", match: "git *", decision: "allow" });
    const again = store.add({ botId: "nova", kind: "exec", match: "git *", decision: "allow" });
    assert.equal(again.id, a.id, "the same rule twice is one rule");
    assert.equal(new GrantStore(dir).read().rules.length, 1);
    assert.equal(store.setExecution("off").execution, "off");
    assert.equal(store.remove(a.id), true);
    assert.equal(store.remove(a.id), false);
    assert.deepEqual(store.read(), { execution: "off", rules: [] });
    assert.throws(() => store.add({ botId: "nova", kind: "exec", match: " ", decision: "allow" }));

    writeFileSync(join(dir, GRANTS_FILE), "{ not json");
    assert.deepEqual(store.read(), NO_GRANTS);
    writeFileSync(join(dir, GRANTS_FILE), JSON.stringify({ execution: "ask", rules: [{ id: "x", kind: "exec" }, a] }));
    assert.deepEqual(store.read().rules, [a], "a damaged rule is dropped, the rest kept");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rules: a card suggests a command's first word, or a file's folder; none for a link", () => {
  const machine = { platform: "win32", localRoot: "C:\\Users\\me" };
  assert.deepEqual(suggestRule("nova", exec("git status --short"), machine), {
    botId: "nova",
    kind: "exec",
    match: "git *",
    decision: "allow",
  });
  assert.equal(suggestRule("nova", exec("ls"), machine)?.match, "ls");
  const download: LocalAction = { kind: "download", from: "r.md", path: "Desktop\\r.md" };
  assert.equal(suggestRule("nova", download, machine)?.match, "C:\\Users\\me\\Desktop");
  assert.equal(suggestRule("nova", list("D:\\Work"), machine)?.match, "D:\\Work");
  assert.equal(
    suggestRule("nova", { kind: "tool", name: "open", input: { path: "https://x.org" } }, machine),
    undefined,
  );
  assert.equal(absoluteOn("linux", "/home/me", "~/notes.txt"), "/home/me/notes.txt");
  assert.equal(absoluteOn("linux", "/home/me", "/etc/hosts"), "/etc/hosts");
});

test("rules: how rules and actions read; only well-formed actions are taken", () => {
  assert.equal(describeRule({ kind: "exec", match: "git *" }), "Commands: git *");
  assert.equal(
    describeRule({ kind: "download", match: "C:\\Users\\me" }),
    "Saving files from the bot in C:\\Users\\me",
  );
  assert.equal(describeRule({ kind: "open" }), "Opening files: anything");
  assert.equal(describeAction(exec("git status"), "Workstation"), "Run on Workstation: git status");
  assert.equal(isLocalAction(exec("ls")), true);
  for (const bad of [
    null,
    {},
    { kind: "exec" },
    { kind: "exec", command: "" },
    { kind: "tool", name: "rm", input: { path: "x" } },
  ]) {
    assert.equal(isLocalAction(bad), false, JSON.stringify(bad));
  }
});
