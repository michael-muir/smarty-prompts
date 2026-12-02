// Teach a task routes (#261) under /bots/:id/teach. Only http.ts calls this; frames are never logged or kept.
import type { ReadyModel } from "../agent/roles.ts";
import type { Bot, TeachInfo } from "../types.ts";
import { checkDraft, draftSkill, MAX_FRAMES, MAX_NOTE_CHARS, type Recording } from "./draft.ts";
import { SkillExistsError, SkillRejectedError, type SkillSaver } from "./saver.ts";

/** A request body's limit: MAX_FRAMES large JPEGs as base64, with room to spare. */
export const MAX_TEACH_BODY = 16_000_000;

export interface TeachRouteDeps {
  bot(id: string): Bot | undefined;
  /** The model that would see the frames for this bot, or why there's none. */
  model(bot: Bot, signal: AbortSignal): Promise<ReadyModel | string>;
  saver: SkillSaver;
}

export type TeachResult = { status: number; body?: unknown };

const bad = (error: string): TeachResult => ({ status: 400, body: { error } });
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** Reads a recording from a request body, or says what is wrong. */
export function parseRecording(body: Record<string, unknown>): Recording | string {
  const { frames, mimeType, seconds, note } = body;
  if (!Array.isArray(frames) || !frames.length || frames.length > MAX_FRAMES) {
    return `frames must be 1 to ${MAX_FRAMES} images.`;
  }
  if (!frames.every((f): f is string => typeof f === "string" && f.length > 0 && BASE64.test(f))) {
    return "frames must be base64 images.";
  }
  if (mimeType !== "image/jpeg" && mimeType !== "image/png") return "mimeType must be image/jpeg or image/png.";
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) return "seconds must be a number.";
  if (note !== undefined && (typeof note !== "string" || note.length > MAX_NOTE_CHARS)) {
    return `note must be text of at most ${MAX_NOTE_CHARS} characters.`;
  }
  const trimmed = typeof note === "string" ? note.trim() : "";
  return { frames, mimeType, seconds, ...(trimmed ? { note: trimmed } : {}) };
}

/** One request under /bots/:id/teach (`rest` is what follows "teach"). Undefined when no route matches. */
export async function teachRoute(
  d: TeachRouteDeps,
  method: string,
  botId: string,
  rest: string[],
  json: () => Promise<Record<string, unknown>>,
  signal: AbortSignal,
): Promise<TeachResult | undefined> {
  const bot = d.bot(botId);
  const [first] = rest;

  if (method === "GET" && rest.length === 0) {
    if (!bot) return { status: 404, body: { error: "No such bot" } };
    const ready = await d.model(bot, signal);
    const info: TeachInfo = typeof ready === "string" ? { model: null, reason: ready } : { model: ready.label };
    return { status: 200, body: info };
  }

  if (method === "POST" && first === "draft" && rest.length === 1) {
    if (!bot) return { status: 404, body: { error: "No such bot" } };
    const recording = parseRecording(await json());
    if (typeof recording === "string") return bad(recording);
    const ready = await d.model(bot, signal);
    if (typeof ready === "string") return bad(ready);
    try {
      return { status: 200, body: { draft: await draftSkill(ready, recording, signal), model: ready.label } };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`${botId}'s teach draft failed: ${message}`);
      return { status: 502, body: { error: message } };
    }
  }

  if (method === "POST" && first === "save" && rest.length === 1) {
    if (!bot) return { status: 404, body: { error: "No such bot" } };
    const skill = checkDraft(await json());
    if (typeof skill === "string") return bad(skill);
    try {
      return { status: 201, body: await d.saver.save(skill, botId) };
    } catch (err) {
      if (err instanceof SkillExistsError) return { status: 409, body: { error: err.message } };
      if (err instanceof SkillRejectedError) return bad(err.message);
      throw err;
    }
  }

  return undefined;
}
