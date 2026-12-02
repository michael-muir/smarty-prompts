// The local speech provider (#36): whisper.cpp's server for speech to text and Piper's HTTP server for text to
// speech, both on this computer (or wherever the owner points them). No hosted service is ever called.
import {
  isRecord,
  type SpeechLanguage,
  type SpeechProvider,
  type SpeechVoice,
  str,
  timeout,
  WHISPER_LANGUAGES,
} from "./types.ts";

export interface LocalOptions {
  /** Read on every call, so a changed setting applies at once. */
  whisperUrl: () => string;
  piperUrl: () => string;
}

/** whisper.cpp's /inference answer: the text. */
export const parseWhisper = (body: unknown): string => (isRecord(body) ? str(body.text).trim() : "");

/** Piper's /voices answer: { "<voice>": <voice config> }, as voices. */
export function parsePiperVoices(body: unknown): SpeechVoice[] {
  if (!isRecord(body)) return [];
  return Object.entries(body)
    .map(([id, config]) => {
      const language = isRecord(config) && isRecord(config.language) ? config.language : {};
      const dataset = isRecord(config) ? str(config.dataset) : "";
      const quality = isRecord(config) && isRecord(config.audio) ? str(config.audio.quality) : "";
      const lang = str(language.code);
      return {
        id,
        name: dataset ? dataset.charAt(0).toUpperCase() + dataset.slice(1) : id,
        ...(lang ? { language: lang } : {}),
        description: [str(language.name_english), str(language.country_english), quality].filter(Boolean).join(", "),
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}

const unreachable = (engine: string, url: string) =>
  new Error(`Couldn't reach the local ${engine} at ${url}. Start it, or change its address in Settings › Voice.`);

export function localSpeech(opts: LocalOptions): SpeechProvider {
  const base = (u: string) => u.replace(/\/+$/, "");
  return {
    id: "local",
    enabled: () => true,

    async transcribe(audio, { mimeType, language }, signal) {
      const url = base(opts.whisperUrl());
      const form = new FormData();
      form.set("file", new Blob([Buffer.from(audio)], { type: mimeType }), "audio.wav");
      form.set("temperature", "0.0");
      form.set("response_format", "json");
      form.set("language", language || "auto");
      let res: Response;
      try {
        res = await fetch(`${url}/inference`, { method: "POST", body: form, signal: timeout(signal) });
      } catch (err) {
        if (signal.aborted) throw err;
        throw unreachable("speech-to-text server (whisper.cpp)", url);
      }
      if (!res.ok) throw new Error(`whisper.cpp couldn't transcribe it (HTTP ${res.status}).`);
      return { text: parseWhisper(await res.json()), ...(language && language !== "auto" ? { language } : {}) };
    },

    async speak(text, { voice, speed }, signal) {
      const url = base(opts.piperUrl());
      let res: Response;
      try {
        res = await fetch(`${url}/synthesize`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          // Piper's speed is a length scale: 1.25x faster is 0.8 as long.
          body: JSON.stringify({ text, ...(voice ? { voice } : {}), length_scale: Number((1 / speed).toFixed(3)) }),
          signal: timeout(signal),
        });
      } catch (err) {
        if (signal.aborted) throw err;
        throw unreachable("text-to-speech server (Piper)", url);
      }
      if (!res.ok || !res.body) throw new Error(`Piper couldn't speak it (HTTP ${res.status}).`);
      return { contentType: res.headers.get("content-type") || "audio/wav", body: res.body };
    },

    async voices(signal) {
      const url = base(opts.piperUrl());
      let res: Response;
      try {
        res = await fetch(`${url}/voices`, { signal: timeout(signal) });
      } catch (err) {
        if (signal.aborted) throw err;
        throw unreachable("text-to-speech server (Piper)", url);
      }
      if (!res.ok) throw new Error(`Piper couldn't list its voices (HTTP ${res.status}).`);
      return parsePiperVoices(await res.json());
    },

    languages: (): SpeechLanguage[] => WHISPER_LANGUAGES,
  };
}
