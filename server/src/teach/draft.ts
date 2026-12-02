// Teach a task (#261): turns a recording's sampled frames into a draft skill with the computer-use model.
import { completeSimple, type ImageContent, type TextContent } from "@mariozechner/pi-ai";
import type { ReadyModel } from "../agent/roles.ts";
import type { SkillDraft } from "../types.ts";

export const MAX_FRAMES = 16;
export const MAX_STEPS = 30;
export const MAX_STEP_CHARS = 500;
export const MAX_DESCRIPTION_CHARS = 300;
export const MAX_NAME_CHARS = 64;
export const MAX_NOTE_CHARS = 2000;

export interface Recording {
  /** Base64 images, in the order they were taken. */
  frames: string[];
  mimeType: "image/jpeg" | "image/png";
  seconds: number;
  /** What the person says the task is, if they said. */
  note?: string;
}

const DRAFT_PROMPT = [
  "You watch screenshots of a person doing a task on their computer, taken in order while they worked.",
  "Write the task as a reusable skill another assistant can follow on any computer.",
  'Answer only with JSON: {"name":"<short-name-with-hyphens>","description":"<one sentence: what it does and when to use it>","steps":["<step>", ...]}.',
  "Each step is one clear action in plain words, naming the app, page, button or field it uses.",
  "Leave out personal details you see (names, addresses, numbers, passwords); describe them as inputs instead.",
  'Ignore the small "Recording" window: it is the recorder, not part of the task.',
].join("\n");

/** Names Windows keeps for devices, which can't be folder names there. */
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/;

/** A name as a slug: lowercase letters, digits and single hyphens, at most MAX_NAME_CHARS. */
export function slugName(text: string): string {
  const slug = text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_NAME_CHARS)
    .replace(/-+$/, "");
  return RESERVED.test(slug) ? `${slug}-skill` : slug;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Checks a draft from untrusted input (the model's answer, or a reviewed draft), or says what is wrong. */
export function checkDraft(v: unknown): SkillDraft | string {
  if (!isRecord(v)) return "A skill needs a name, a description and steps.";
  const name = typeof v.name === "string" ? slugName(v.name) : "";
  if (!name) return "Give the skill a name.";
  const description = typeof v.description === "string" ? v.description.trim() : "";
  if (!description) return "Give the skill a description.";
  if (description.length > MAX_DESCRIPTION_CHARS) {
    return `Keep the description to ${MAX_DESCRIPTION_CHARS} characters.`;
  }
  if (!Array.isArray(v.steps)) return "A skill needs steps.";
  const steps = v.steps.flatMap((s) => (typeof s === "string" && s.trim() ? [s.trim()] : []));
  if (!steps.length) return "A skill needs at least one step.";
  if (steps.length > MAX_STEPS) return `Keep it to ${MAX_STEPS} steps.`;
  if (steps.some((s) => s.length > MAX_STEP_CHARS)) return `Keep each step to ${MAX_STEP_CHARS} characters.`;
  return { name, description, steps };
}

/** Reads the model's answer: the first JSON object in it, checked as a draft. */
export function parseDraft(text: string): SkillDraft | string {
  const json = /\{[\s\S]*\}/.exec(text)?.[0];
  if (!json) return "The model didn't answer with steps.";
  try {
    return checkDraft(JSON.parse(json));
  } catch {
    return "The model's answer couldn't be read as steps.";
  }
}

/** The request the model sees: the note and length, then the frames in order. */
export function draftContent(recording: Recording): (TextContent | ImageContent)[] {
  const intro = [
    `${recording.frames.length} screenshots from a ${Math.max(1, Math.round(recording.seconds))}-second recording.`,
    recording.note ? `The person says: ${recording.note}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  return [
    { type: "text", text: intro },
    ...recording.frames.map((data): ImageContent => ({ type: "image", data, mimeType: recording.mimeType })),
  ];
}

/** Asks the model for the steps. Rejects with a plain message when it fails or its answer can't be used. */
export async function draftSkill(ready: ReadyModel, recording: Recording, signal: AbortSignal): Promise<SkillDraft> {
  if (!ready.model.input.includes("image")) {
    throw new Error(`${ready.label} can't see images. Choose a computer-use model that can in Settings › Models.`);
  }
  const answer = await completeSimple(
    ready.model,
    {
      systemPrompt: DRAFT_PROMPT,
      messages: [{ role: "user", content: draftContent(recording), timestamp: Date.now() }],
    },
    { apiKey: ready.apiKey, signal, maxTokens: 4000 },
  );
  if (answer.stopReason === "aborted") throw new Error("Stopped.");
  if (answer.stopReason === "error") throw new Error(answer.errorMessage || `${ready.label} didn't answer.`);
  const draft = parseDraft(answer.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join(""));
  if (typeof draft === "string") throw new Error(draft);
  return draft;
}
