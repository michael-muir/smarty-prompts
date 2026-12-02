// Teach a task (#261): where a reviewed skill is saved. The skills store (#257) takes over from folderSkillSaver.
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SkillDraft } from "../types.ts";

/** Thrown when a skill with that name exists already. */
export class SkillExistsError extends Error {}

export interface SkillSaver {
  /** Saves the skill for every bot; rejects with SkillExistsError when the name is taken. */
  save(skill: SkillDraft, botId: string): Promise<{ name: string }>;
}

/** The skill as SKILL.md: front matter with its name and description, then the steps. */
export function skillMarkdown(skill: SkillDraft): string {
  const quoted = (s: string) => JSON.stringify(s);
  return [
    "---",
    `name: ${skill.name}`,
    `description: ${quoted(skill.description)}`,
    "---",
    "",
    `# ${skill.name}`,
    "",
    ...skill.steps.map((s, i) => `${i + 1}. ${s.replace(/\s*\n\s*/g, " ")}`),
    "",
  ].join("\n");
}

/** Writes DATA_DIR/skills/<name>/SKILL.md, the layout the skills store reads (TRD §7). */
export function folderSkillSaver(dataDir: string): SkillSaver {
  return {
    save: async (skill) => {
      const root = join(dataDir, "skills");
      mkdirSync(root, { recursive: true });
      const taken = () => new SkillExistsError(`There's a skill called ${skill.name} already. Choose another name.`);
      const target = join(root, skill.name);
      if (existsSync(target)) throw taken();
      // Written beside it, then renamed: a failed write never leaves a folder that takes the name.
      const staging = join(root, `.${skill.name}-${process.pid}-${Date.now()}`);
      mkdirSync(staging);
      try {
        writeFileSync(join(staging, "SKILL.md"), skillMarkdown(skill), "utf8");
        renameSync(staging, target);
      } catch (err) {
        rmSync(staging, { recursive: true, force: true });
        // Saved by someone else meanwhile.
        if (existsSync(target)) throw taken();
        throw err;
      }
      return { name: skill.name };
    },
  };
}
