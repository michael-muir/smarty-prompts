// Tests for Settings › Memory and Settings › Skills searches (#262).
import assert from "node:assert/strict";
import { test } from "node:test";
import { shownMemories, shownSkills } from "../src/settings/knowledge.ts";

test("memory search matches text and lists the newest first", () => {
  const m = (id: string, text: string, updatedAt: number) => ({ id, botId: "b", text, createdAt: 0, updatedAt });
  const list = [m("a", "Likes tea", 1), m("b", "Deploys on Fridays", 3), m("c", "Tea with lemon", 2)];
  assert.deepEqual(
    shownMemories(list, "").map((x) => x.id),
    ["b", "c", "a"],
  );
  assert.deepEqual(
    shownMemories(list, " TEA ").map((x) => x.id),
    ["c", "a"],
  );
});

test("skill search matches the name or the description", () => {
  const s = (slug: string, name: string, description: string) => ({ slug, name, description, updatedAt: 0 });
  const list = [s("a", "Weekly report", "Sums up the week"), s("b", "Inbox triage", "Sorts new files")];
  assert.deepEqual(
    shownSkills(list, "files").map((x) => x.slug),
    ["b"],
  );
  assert.equal(shownSkills(list, "").length, 2);
});
