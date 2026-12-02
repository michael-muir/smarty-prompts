// The hosted speech provider (#36): OpenAI-compatible audio APIs. Off until its key is saved; never a fallback.
import { isRecord, type SpeechProvider, str, timeout, WHISPER_LANGUAGES } from "./types.ts";

export const OPENAI_VOICES = ["alloy", "ash", "ballad", "coral", "echo", "fable", "nova", "onyx", "sage", "shimmer"];

export interface OpenAISpeechOptions {
  key: () => string | undefined;
  baseUrl?: string;
}

export const parseTranscription = (body: unknown): string => (isRecord(body) ? str(body.text).trim() : "");

const errorOf = (body: unknown): string => (isRecord(body) && isRecord(body.error) ? str(body.error.message) : "");

export function openAISpeech(opts: OpenAISpeechOptions): SpeechProvider {
  const base = (opts.baseUrl ?? "https://api.openai.com/v1").replace(/\/+$/, "");
  const key = () => {
    const k = opts.key();
    if (!k) throw new Error("Add an OpenAI key in Settings › Voice first.");
    return k;
  };
  const fail = async (res: Response, what: string): Promise<never> => {
    const body: unknown = await res.json().catch(() => null);
    // The service's message never holds the key; still, only its text is passed on.
    throw new Error(`${what} failed: ${errorOf(body) || `HTTP ${res.status}`}`);
  };
  return {
    id: "openai",
    enabled: () => Boolean(opts.key()),

    async transcribe(audio, { mimeType, language }, signal) {
      const form = new FormData();
      form.set("file", new Blob([Buffer.from(audio)], { type: mimeType }), "audio.wav");
      form.set("model", "whisper-1");
      if (language && language !== "auto") form.set("language", language);
      const res = await fetch(`${base}/audio/transcriptions`, {
        method: "POST",
        headers: { authorization: `Bearer ${key()}` },
        body: form,
        signal: timeout(signal),
      });
      if (!res.ok) return fail(res, "Transcribing");
      return { text: parseTranscription(await res.json()) };
    },

    async speak(text, { voice, speed }, signal) {
      const res = await fetch(`${base}/audio/speech`, {
        method: "POST",
        headers: { authorization: `Bearer ${key()}`, "content-type": "application/json" },
        body: JSON.stringify({
          model: "tts-1",
          input: text,
          voice: voice && OPENAI_VOICES.includes(voice) ? voice : "alloy",
          speed,
          response_format: "wav",
        }),
        signal: timeout(signal),
      });
      if (!res.ok || !res.body) return fail(res, "Speaking");
      return { contentType: res.headers.get("content-type") || "audio/wav", body: res.body };
    },

    voices: async () => OPENAI_VOICES.map((id) => ({ id, name: id.charAt(0).toUpperCase() + id.slice(1) })),
    languages: () => WHISPER_LANGUAGES,
  };
}
