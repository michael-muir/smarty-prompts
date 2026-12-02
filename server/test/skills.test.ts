// Tests for the skills library (#257): SKILL.md folders, the skill tools, the run's skill list and the routes.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runInstructions, runShape, systemPrompt } from "../src/agent/loop.ts";
import { skillsRoute } from "../src/skills/routes.ts";
import { parseSkillFile, SkillStore, slugFor } from "../src/skills/store.ts";
import { defaultTools, listSkillsTool, readSkillTool, saveSkillTool } from "../src/tools/index.ts";
import { defaultPolicy } from "../src/tools/policy.ts";
import type { RunCallbacks, RunRequest } from "../src/types.ts";

function withStore(fn: (store: SkillStore, dir: string) => Promise<void> | void): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "smarty-skills-"));
  return (async () => {
    try {
      await fn(new SkillStore(dir), dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  })();
}

const draft = { name: "Weekly report", description: "Sums up the week's work.", instructions: "1. Look.\n2. Write." };

test("saves, reads and lists SKILL.md folders", async () => {
  await withStore((store, dir) => {
    const saved = store.save(draft);
    assert.equal(saved.slug, "weekly-report");
    const text = readFileSync(join(dir, "skills", "weekly-report", "SKILL.md"), "utf8");
    assert.match(text, /^---\nname: Weekly report\ndescription: Sums up the week's work\.\n---\n/);
    assert.deepEqual(parseSkillFile(text), {
      name: draft.name,
      description: draft.description,
      instructions: draft.instructions,
    });
    assert.equal(store.find("weekly REPORT")?.slug, "weekly-report");
    // A folder without a name in its front matter, or not a slug, is skipped.
    mkdirSync(join(dir, "skills", "broken"));
    writeFileSync(join(dir, "skills", "broken", "SKILL.md"), "no front matter");
    mkdirSync(join(dir, "skills", "Not A Slug"));
    assert.deepEqual(
      store.list().map((s) => s.slug),
      ["weekly-report"],
    );
    assert.equal(store.get("../skills"), undefined);
    assert.equal(slugFor("  Hello, World!  "), "hello-world");
    assert.equal(slugFor("!!!"), "");
    assert.throws(() => store.save({ ...draft, name: "!!!" }), /letters or numbers/);
    assert.throws(() => store.save({ ...draft, instructions: "use sk-abcdefghijklmnopqrstuvwx" }), /password or key/);
    assert.throws(() => store.save(draft, { secrets: { K: "Sums up the week" } }), /password or key/);
    assert.equal(store.remove("weekly-report"), true);
    assert.equal(store.list().length, 0);
  });
});

test("the skill tools list, read and save; save asks", async () => {
  await withStore(async (store, dir) => {
    const skills = store.access(() => ({}));
    const ctx = { workspaceDir: dir, signal: new AbortController().signal, skills };
    assert.match((await listSkillsTool.run({}, ctx)).output, /No skills/);
    const saved = await saveSkillTool.run(draft, ctx);
    assert.equal(saved.ok, true);
    assert.match((await listSkillsTool.run({}, ctx)).output, /Weekly report \(weekly-report\): Sums up/);
    assert.match((await readSkillTool.run({ name: "Weekly report" }, ctx)).output, /2\. Write\./);
    assert.equal((await readSkillTool.run({ name: "nope" }, ctx)).ok, false);
    assert.equal(
      (await saveSkillTool.run({ ...draft, instructions: "ghp_abcdefghijklmnopqrstuvwxyz12" }, ctx)).ok,
      false,
    );

    // The policy asks the user before save_skill runs, and not before reading.
    let asked = 0;
    const cb = {
      requestApproval: async () => {
        asked++;
        return { allow: false as const, reason: "no" };
      },
    } as unknown as RunCallbacks;
    const req = { signal: new AbortController().signal } as RunRequest;
    const call = { id: "1", tool: "save_skill", input: draft, summary: "" };
    assert.equal((await defaultPolicy().decide(saveSkillTool, call, req, cb)).allow, false);
    assert.equal((await defaultPolicy().decide(readSkillTool, call, req, cb)).allow, true);
    assert.equal(asked, 1);
  });
});

test("every run's system prompt lists the skills", async () => {
  await withStore((store) => {
    store.save(draft);
    const req = {
      botId: "b",
      botName: "B",
      prompt: "hi",
      workspaceDir: ".",
      instructions: "Be kind.",
      skills: store.access(() => ({})),
      signal: new AbortController().signal,
    } satisfies RunRequest;
    const shape = runShape(req);
    const offered = defaultTools().filter((t) => t.available?.(shape) ?? true);
    assert.ok(offered.some((t) => t.spec.name === "save_skill"));
    const prompt = systemPrompt(runInstructions(req), offered, shape);
    assert.match(prompt, /- Weekly report: Sums up the week's work\./);
    assert.doesNotMatch(prompt, /2\. Write\./, "names and descriptions only");
  });
});

test("the skill routes list, read, edit and delete", async () => {
  await withStore((store) => {
    store.save(draft);
    assert.equal((skillsRoute(store, "GET", [], {}).body as unknown[]).length, 1);
    assert.equal(skillsRoute(store, "GET", ["weekly-report"], {}).status, 200);
    assert.equal(skillsRoute(store, "GET", ["nope"], {}).status, 404);
    const edited = skillsRoute(store, "PUT", ["weekly-report"], { ...draft, name: "Friday report" });
    assert.equal(edited.status, 200);
    assert.equal(store.get("weekly-report")?.name, "Friday report", "an edit keeps the folder");
    assert.equal(skillsRoute(store, "PUT", ["weekly-report"], { name: 1 }).status, 400);
    assert.equal(skillsRoute(store, "PUT", ["weekly-report"], { ...draft, instructions: " " }).status, 400);
    assert.equal(skillsRoute(store, "DELETE", ["weekly-report"], {}).status, 200);
    assert.equal(skillsRoute(store, "DELETE", ["weekly-report"], {}).status, 404);
  });
});
