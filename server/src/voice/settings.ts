// Voice settings (#36): the account's provider and the local engines' addresses, in <dataDir>/voice-settings.json,
// and reading a bot's own voice settings from request input.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BotVoice } from "../types.ts";
import { isLanguage, isRecord, MAX_SPEED, MIN_SPEED, type SpeechProviderId } from "./types.ts";

export interface VoiceSettings {
  provider: SpeechProviderId;
  whisperUrl: string;
  piperUrl: string;
}

export const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
  provider: "local",
  whisperUrl: "http://127.0.0.1:8080",
  piperUrl: "http://127.0.0.1:5000",
};

const isHttp = (v: unknown): v is string => typeof v === "string" && /^https?:\/\/[^\s]+$/.test(v) && v.length < 500;

export class VoiceSettingsStore {
  private readonly file: string;

  constructor(dataDir: string) {
    this.file = join(dataDir, "voice-settings.json");
  }

  get(): VoiceSettings {
    if (!existsSync(this.file)) return { ...DEFAULT_VOICE_SETTINGS };
    try {
      const raw: unknown = JSON.parse(readFileSync(this.file, "utf8"));
      const v = isRecord(raw) ? raw : {};
      return {
        provider: v.provider === "openai" ? "openai" : "local",
        whisperUrl: isHttp(v.whisperUrl) ? v.whisperUrl : DEFAULT_VOICE_SETTINGS.whisperUrl,
        piperUrl: isHttp(v.piperUrl) ? v.piperUrl : DEFAULT_VOICE_SETTINGS.piperUrl,
      };
    } catch (err) {
      console.error("couldn't read voice-settings.json; using the defaults", err);
      return { ...DEFAULT_VOICE_SETTINGS };
    }
  }

  /** Applies a change from request input, or says what is wrong. */
  update(input: Record<string, unknown>, openaiReady: boolean): VoiceSettings | string {
    const next = this.get();
    if (input.provider !== undefined) {
      if (input.provider !== "local" && input.provider !== "openai") return 'provider must be "local" or "openai"';
      if (input.provider === "openai" && !openaiReady) return "Add an OpenAI key first.";
      next.provider = input.provider;
    }
    for (const key of ["whisperUrl", "piperUrl"] as const) {
      if (input[key] === undefined) continue;
      if (!isHttp(input[key])) return `${key} must be an http(s) address`;
      next[key] = input[key];
    }
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(next, null, 2));
    renameSync(tmp, this.file);
    return next;
  }
}

/** A bot's voice settings from request input; null clears them. */
export function parseBotVoice(v: unknown): BotVoice | null | string {
  if (v === null) return null;
  if (!isRecord(v)) return "voice must be {voice?, speed?, language?} or null";
  const out: BotVoice = {};
  if (v.voice !== undefined) {
    if (typeof v.voice !== "string" || !/^[\w.-]{1,100}$/.test(v.voice)) return "voice must be a voice id";
    out.voice = v.voice;
  }
  if (v.speed !== undefined) {
    if (typeof v.speed !== "number" || v.speed < MIN_SPEED || v.speed > MAX_SPEED) {
      return `speed must be between ${MIN_SPEED} and ${MAX_SPEED}`;
    }
    out.speed = v.speed;
  }
  if (v.language !== undefined) {
    if (typeof v.language !== "string" || !isLanguage(v.language)) return "language must be a language code or auto";
    out.language = v.language;
  }
  return out;
}
