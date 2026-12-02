// Teach a task (#261): where a reviewed skill is saved. The skills store (#257) takes over from folderSkillSaver.
import { mkdirSync, writeFileSync } from "node:fs";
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
      mkdirSync(join(dataDir, "skills"), { recursive: true });
      const dir = join(dataDir, "skills", skill.name);
      try {
        mkdirSync(dir);
      } catch (err) {
        if (err instanceof Error && "code" in err && err.code === "EEXIST") {
          throw new SkillExistsError(`There's a skill called ${skill.name} already. Choose another name.`);
        }
        throw err;
      }
      writeFileSync(join(dir, "SKILL.md"), skillMarkdown(skill), { encoding: "utf8", flag: "wx" });
      return { name: skill.name };
    },
  };
}
