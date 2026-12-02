// Teach a task (issue 264): the pure parts of the teach dialog, its steps and turning the review fields into a skill.
import type { SkillDraft } from "../../../contracts/src/index.ts";

/** Where the dialog is: about to record, recording, writing the steps, failed to, reviewing, saving, saved. */
export type TeachStep = "start" | "starting" | "recording" | "drafting" | "failed" | "review" | "saving" | "saved";

export interface ReviewFields {
  name: string;
  description: string;
  /** One step a line, numbered or not. */
  steps: string;
}

/** The steps as the review card shows them: numbered, one a line. */
export function stepsText(steps: readonly string[]): string {
  return steps.map((s, i) => `${i + 1}. ${s}`).join("\n");
}

/** The fields as a skill: steps one a line, numbering and blank lines dropped. The gateway checks the rest. */
export function reviewedDraft(fields: ReviewFields): SkillDraft {
  return {
    name: fields.name.trim(),
    description: fields.description.trim(),
    steps: fields.steps
      .split("\n")
      .map((line) => line.replace(/^\s*\d+[.)](\s+|$)/, "").trim())
      .filter(Boolean),
  };
}

/** Whether Save can be pressed: a name, a description and at least one step. */
export function canSave(fields: ReviewFields): boolean {
  const d = reviewedDraft(fields);
  return d.name !== "" && d.description !== "" && d.steps.length > 0;
}

/** Seconds as m:ss. */
export function elapsed(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
