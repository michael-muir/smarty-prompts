// What Settings › Memory and Settings › Skills show for a search (issue 262): plain functions, tested without a browser.
import type { Memory, SkillSummary } from "../../../contracts/src/index.ts";

/** Memories whose text matches a search, newest first. */
export function shownMemories(memories: readonly Memory[], query: string): Memory[] {
  const q = query.trim().toLowerCase();
  return memories.filter((m) => !q || m.text.toLowerCase().includes(q)).sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Skills whose name or description matches a search. */
export function shownSkills(skills: readonly SkillSummary[], query: string): SkillSummary[] {
  const q = query.trim().toLowerCase();
  return skills.filter((s) => !q || `${s.name} ${s.description}`.toLowerCase().includes(q));
}
