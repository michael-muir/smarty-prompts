// Teach a task (#261): saving a reviewed skill into the skills store (#257), its steps as the instructions.
import { SkillError, type SkillStore, slugFor } from "../skills/store.ts";
import type { SkillDraft } from "../types.ts";

/** Thrown when a skill with that name exists already. */
export class SkillExistsError extends Error {}

/** Thrown when the store won't take the skill (it holds a secret, say); the message says why. */
export class SkillRejectedError extends Error {}

export interface SkillSaver {
  /** Saves the skill for every bot; rejects with SkillExistsError when the name is taken. */
  save(skill: SkillDraft, botId: string): Promise<{ name: string }>;
}

/** The steps as a skill's instructions: a numbered list, one step a line. */
export function stepsInstructions(steps: readonly string[]): string {
  return steps.map((s, i) => `${i + 1}. ${s.replace(/\s*\n\s*/g, " ")}`).join("\n");
}

/**
 * Saves into the skills store, never over a skill that's there: the store's own save would replace it. The bot's
 * secrets are checked for, as when a bot saves a skill itself.
 */
export function storeSkillSaver(
  store: SkillStore,
  secrets: (botId: string) => Readonly<Record<string, string>>,
): SkillSaver {
  return {
    save: async (skill, botId) => {
      if (store.get(slugFor(skill.name))) {
        throw new SkillExistsError(`There's a skill called ${skill.name} already. Choose another name.`);
      }
      try {
        const saved = store.save(
          { name: skill.name, description: skill.description, instructions: stepsInstructions(skill.steps) },
          { secrets: secrets(botId) },
        );
        return { name: saved.name };
      } catch (err) {
        if (err instanceof SkillError) throw new SkillRejectedError(err.message);
        throw err;
      }
    },
  };
}
