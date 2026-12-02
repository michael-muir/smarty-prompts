// Voice chat (#36): pure helpers the voice card, picker and composer share.
import type { VoiceLanguage, VoiceOption } from "../../../client/src/gateway-client.ts";

export const MIN_SPEED = 0.5;
export const MAX_SPEED = 2;
export const SPEED_STEP = 0.05;

/** A speed as the picker shows it: "1.0x", "1.25x". */
export function speedLabel(speed: number): string {
  const s = Math.round(speed * 100) / 100;
  return `${Number.isInteger(s * 10) ? s.toFixed(1) : s.toFixed(2)}x`;
}

export const clampSpeed = (v: number) =>
  Math.min(MAX_SPEED, Math.max(MIN_SPEED, Math.round(v / SPEED_STEP) * SPEED_STEP));

/** The Voice row's value: the voice's name (or "Default") and the speed. */
export function voiceRowLabel(voices: readonly VoiceOption[], voiceId: string | undefined, speed: number): string {
  const name = voices.find((v) => v.id === voiceId)?.name ?? "Default";
  return `${name} ${speedLabel(speed)}`;
}

/** The Language row's value: the language's name, Auto-detect when none is set. */
export function languageLabel(languages: readonly VoiceLanguage[], code: string | undefined): string {
  if (!code || code === "auto") return "Auto-detect";
  return languages.find((l) => l.code === code)?.name ?? code;
}

/** The composer's round button: Stop while busy, Send with text, the voice turn when empty (and voice is on). */
export function composerAction(s: { draft: string; busy: boolean; voice: boolean }): "stop" | "send" | "voice" {
  if (s.busy) return "stop";
  if (s.voice && s.draft.trim() === "") return "voice";
  return "send";
}

/** A reply cut to what the speak route takes. */
export const speakable = (text: string) => (text.length > 4000 ? `${text.slice(0, 3999)}…` : text);
