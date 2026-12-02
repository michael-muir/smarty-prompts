// Voice (#36): the speech provider contract, and the limits every provider shares.

export interface SpeechVoice {
  id: string;
  name: string;
  language?: string;
  description?: string;
}

export interface SpeechLanguage {
  code: string;
  name: string;
}

export type SpeechProviderId = "local" | "openai";

export interface SpeechProvider {
  readonly id: SpeechProviderId;
  /** Usable without more setup (the hosted one needs its key). */
  enabled(): boolean;
  transcribe(
    audio: Uint8Array,
    opts: { mimeType: string; language?: string },
    signal: AbortSignal,
  ): Promise<{ text: string; language?: string }>;
  /** The audio as it arrives, so the client can start playing before the end. */
  speak(
    text: string,
    opts: { voice?: string; speed: number },
    signal: AbortSignal,
  ): Promise<{ contentType: string; body: ReadableStream<Uint8Array> }>;
  voices(signal: AbortSignal): Promise<SpeechVoice[]>;
  languages(): SpeechLanguage[];
}

export const MAX_AUDIO_BYTES = 25_000_000;
export const MAX_SPEAK_CHARS = 4000;
export const SPEECH_TIMEOUT_MS = 60_000;
export const MIN_SPEED = 0.5;
export const MAX_SPEED = 2;

/** The secret store entry for the hosted provider's key. */
export const OPENAI_VOICE_SECRET = "voice:openai";

/** Whisper's languages (the ones the voice picker lists first); "auto" is offered on top by the routes. */
export const WHISPER_LANGUAGES: SpeechLanguage[] = [
  { code: "en", name: "English" },
  { code: "ar", name: "Arabic" },
  { code: "bn", name: "Bengali" },
  { code: "ca", name: "Catalan" },
  { code: "zh", name: "Chinese" },
  { code: "cs", name: "Czech" },
  { code: "da", name: "Danish" },
  { code: "nl", name: "Dutch" },
  { code: "fi", name: "Finnish" },
  { code: "fr", name: "French" },
  { code: "de", name: "German" },
  { code: "el", name: "Greek" },
  { code: "he", name: "Hebrew" },
  { code: "hi", name: "Hindi" },
  { code: "hu", name: "Hungarian" },
  { code: "id", name: "Indonesian" },
  { code: "it", name: "Italian" },
  { code: "ja", name: "Japanese" },
  { code: "ko", name: "Korean" },
  { code: "no", name: "Norwegian" },
  { code: "pl", name: "Polish" },
  { code: "pt", name: "Portuguese" },
  { code: "ro", name: "Romanian" },
  { code: "ru", name: "Russian" },
  { code: "es", name: "Spanish" },
  { code: "sv", name: "Swedish" },
  { code: "ta", name: "Tamil" },
  { code: "th", name: "Thai" },
  { code: "tr", name: "Turkish" },
  { code: "uk", name: "Ukrainian" },
  { code: "ur", name: "Urdu" },
  { code: "vi", name: "Vietnamese" },
];

export const isLanguage = (code: string) => code === "auto" || WHISPER_LANGUAGES.some((l) => l.code === code);

export const timeout = (signal: AbortSignal) => AbortSignal.any([signal, AbortSignal.timeout(SPEECH_TIMEOUT_MS)]);

export type Json = Record<string, unknown>;
export const isRecord = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
export const str = (v: unknown): string => (typeof v === "string" ? v : "");
