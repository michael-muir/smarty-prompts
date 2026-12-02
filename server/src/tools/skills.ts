// The skill tools (#257): list_skills, read_skill and save_skill, over the skills every bot shares.
import { SkillError } from "../skills/store.ts";
import { short, str, type Tool } from "./types.ts";

const none = { ok: false, output: "Skills aren't available in this run." };

export const listSkillsTool: Tool = {
  spec: {
    name: "list_skills",
    description: "List the saved skills: reusable instructions for tasks, shared by every bot.",
    inputSchema: { type: "object", properties: {} },
  },
  approval: "none",
  available: (run) => run.skills === true,
  summarize: () => "Listing skills",
  async run(_input, ctx) {
    if (!ctx.skills) return none;
    const list = ctx.skills.list();
    if (!list.length) return { ok: true, output: "No skills saved yet." };
    return { ok: true, output: list.map((s) => `${s.name} (${s.slug}): ${s.description}`).join("\n") };
  },
};

export const readSkillTool: Tool = {
  spec: {
    name: "read_skill",
    description: "Read a skill's full instructions, by its name or slug, before following it.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string", description: "The skill's name or slug." } },
      required: ["name"],
    },
  },
  approval: "none",
  available: (run) => run.skills === true,
  summarize: (input) => `Reading skill ${short(input.name, 60)}`,
  async run(input, ctx) {
    if (!ctx.skills) return none;
    const skill = ctx.skills.read(str(input, "name"));
    if (!skill) return { ok: false, output: "No skill by that name. list_skills shows them all." };
    return { ok: true, output: `# ${skill.name}\n${skill.description}\n\n${skill.instructions}` };
  },
};

/**
 * Saves a skill after the user approves. Input: `{name, description, instructions}`, all text; a skill with the same
 * name is replaced. Teach a task drafts the same three fields.
 */
export const saveSkillTool: Tool = {
  spec: {
    name: "save_skill",
    description:
      "Save reusable instructions as a skill every bot can use later. The user approves it first. " +
      "A skill with the same name is replaced. Never put passwords or keys in a skill.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "A short name, like 'Weekly report'." },
        description: { type: "string", description: "One sentence: what it does and when to use it." },
        instructions: { type: "string", description: "The steps, in Markdown." },
      },
      required: ["name", "description", "instructions"],
    },
  },
  approval: "ask",
  available: (run) => run.skills === true,
  summarize: (input) => `Saving skill ${short(input.name, 60)}`,
  async run(input, ctx) {
    if (!ctx.skills) return none;
    try {
      const saved = ctx.skills.save({
        name: str(input, "name"),
        description: str(input, "description"),
        instructions: str(input, "instructions"),
      });
      return { ok: true, output: `Saved the skill "${saved.name}" (${saved.slug}).` };
    } catch (err) {
      if (err instanceof SkillError) return { ok: false, output: err.message };
      throw err;
    }
  },
};

export const skillTools: Tool[] = [listSkillsTool, readSkillTool, saveSkillTool];
