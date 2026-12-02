// The voice routes (#36): settings, voices, languages, transcribe, speak (streamed) and a voice turn. Only http.ts
// calls this; it hands over the request's parts and writes what comes back.
import type { SecretStore } from "../secrets.ts";
import type { Bot } from "../types.ts";
import type { VoiceSettingsStore } from "./settings.ts";
import {
  isLanguage,
  MAX_SPEAK_CHARS,
  MAX_SPEED,
  MIN_SPEED,
  OPENAI_VOICE_SECRET,
  type SpeechProvider,
  type SpeechProviderId,
} from "./types.ts";

export interface VoiceRouteDeps {
  settings: VoiceSettingsStore;
  providers: ReadonlyMap<SpeechProviderId, SpeechProvider>;
  secrets: SecretStore;
  bot(id: string): Bot | undefined;
  /** Sends text as a normal message from the user; resolves with the entry made. */
  send(botId: string, text: string): Promise<{ entryId: string }>;
}

export type VoiceResult =
  | { status: number; body?: unknown }
  | { status: 200; stream: ReadableStream<Uint8Array>; contentType: string };

const bad = (error: string): VoiceResult => ({ status: 400, body: { error } });

function current(d: VoiceRouteDeps): SpeechProvider | string {
  const id = d.settings.get().provider;
  const p = d.providers.get(id);
  if (!p) return `There's no ${id} speech provider here.`;
  if (!p.enabled()) return id === "openai" ? "Add an OpenAI key in Settings › Voice first." : "Voice isn't set up.";
  return p;
}

const failed = (err: unknown): VoiceResult => ({
  status: 502,
  body: { error: err instanceof Error ? err.message : String(err) },
});

/**
 * One request under /voice (`rest` is what follows it), or a voice turn (`rest` = ["turn", botId]). Undefined when
 * no route matches. `audio` reads the raw request body (capped by http.ts); `json` its JSON.
 */
export async function voiceRoute(
  d: VoiceRouteDeps,
  method: string,
  rest: string[],
  query: URLSearchParams,
  io: { json(): Promise<Record<string, unknown>>; audio(): Promise<{ data: Uint8Array; mimeType: string }> },
  signal: AbortSignal,
): Promise<VoiceResult | undefined> {
  const [first, second] = rest;

  if (first === "settings" && rest.length === 1) {
    const openaiReady = d.providers.get("openai")?.enabled() ?? false;
    if (method === "GET") return { status: 200, body: { ...d.settings.get(), openai: { configured: openaiReady } } };
    if (method === "PUT") {
      const next = d.settings.update(await io.json(), openaiReady);
      return typeof next === "string" ? bad(next) : { status: 200, body: next };
    }
  }

  // Whether each local engine answers, at the given address or the saved one.
  if (method === "POST" && first === "check" && rest.length === 1) {
    const body = await io.json();
    const saved = d.settings.get();
    const url = (v: unknown, fallback: string) => (typeof v === "string" && v ? v : fallback);
    const whisperUrl = url(body.whisperUrl, saved.whisperUrl);
    const piperUrl = url(body.piperUrl, saved.piperUrl);
    for (const u of [whisperUrl, piperUrl]) {
      if (!/^https?:\/\/\S+$/.test(u) || u.length > 500) return bad("Addresses must be http(s) URLs.");
    }
    const [whisper, piper] = await Promise.all([
      checkEngine(whisperUrl, "", false, signal),
      checkEngine(piperUrl, "/voices", true, signal),
    ]);
    return { status: 200, body: { whisper, piper } };
  }

  if (first === "keys" && second === "openai" && rest.length === 2) {
    if (method === "DELETE") {
      d.secrets.delete(OPENAI_VOICE_SECRET);
      // Without its key the hosted provider can't be the current one.
      if (d.settings.get().provider === "openai") d.settings.update({ provider: "local" }, false);
      return { status: 204 };
    }
    if (method === "PUT") {
      const body = await io.json();
      if (typeof body.key !== "string" || !body.key.trim() || body.key.length > 500) return bad("key must be text");
      d.secrets.set(OPENAI_VOICE_SECRET, body.key.trim());
      return { status: 200, body: { configured: true } };
    }
  }

  if (method === "GET" && first === "voices" && rest.length === 1) {
    const p = current(d);
    if (typeof p === "string") return bad(p);
    try {
      return { status: 200, body: { provider: p.id, voices: await p.voices(signal) } };
    } catch (err) {
      return failed(err);
    }
  }

  if (method === "GET" && first === "languages" && rest.length === 1) {
    const p = current(d);
    if (typeof p === "string") return bad(p);
    return { status: 200, body: { languages: [{ code: "auto", name: "Auto-detect" }, ...p.languages()] } };
  }

  if (method === "POST" && first === "transcribe" && rest.length === 1) {
    const p = current(d);
    if (typeof p === "string") return bad(p);
    const language = query.get("language") ?? "auto";
    if (!isLanguage(language)) return bad("language must be a language code or auto");
    const audio = await io.audio();
    try {
      return { status: 200, body: await p.transcribe(audio.data, { mimeType: audio.mimeType, language }, signal) };
    } catch (err) {
      return failed(err);
    }
  }

  if (method === "POST" && first === "speak" && rest.length === 1) {
    const p = current(d);
    if (typeof p === "string") return bad(p);
    const body = await io.json();
    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (!text || text.length > MAX_SPEAK_CHARS) return bad(`text must be 1 to ${MAX_SPEAK_CHARS} characters`);
    const bot = typeof body.botId === "string" ? d.bot(body.botId) : undefined;
    if (typeof body.botId === "string" && !bot) return { status: 404, body: { error: "No such bot" } };
    const speed = typeof body.speed === "number" ? body.speed : (bot?.voice?.speed ?? 1);
    if (speed < MIN_SPEED || speed > MAX_SPEED) return bad(`speed must be between ${MIN_SPEED} and ${MAX_SPEED}`);
    const voice = typeof body.voice === "string" ? body.voice : bot?.voice?.voice;
    try {
      const out = await p.speak(text, { speed, ...(voice ? { voice } : {}) }, signal);
      return { status: 200, stream: out.body, contentType: out.contentType };
    } catch (err) {
      return failed(err);
    }
  }

  // A voice turn (#36): transcribed, then sent like a typed message, so tools, cards and approvals are the same.
  if (method === "POST" && first === "turn" && second && rest.length === 2) {
    const bot = d.bot(second);
    if (!bot) return { status: 404, body: { error: "No such bot" } };
    const p = current(d);
    if (typeof p === "string") return bad(p);
    const language = query.get("language") ?? bot.voice?.language ?? "auto";
    if (!isLanguage(language)) return bad("language must be a language code or auto");
    const audio = await io.audio();
    let text: string;
    try {
      text = (await p.transcribe(audio.data, { mimeType: audio.mimeType, language }, signal)).text;
    } catch (err) {
      return failed(err);
    }
    if (!text) return bad("No speech was heard.");
    const { entryId } = await d.send(bot.id, text);
    return { status: 202, body: { text, entryId } };
  }

  return undefined;
}

/** Whether an engine answers at `base` (#36): any HTTP answer, or JSON from `path` when `json` is set. */
async function checkEngine(
  base: string,
  path: string,
  json: boolean,
  signal: AbortSignal,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const url = `${base.replace(/\/+$/, "")}${path || "/"}`;
  try {
    const res = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) });
    if (!json) {
      await res.body?.cancel();
      return { ok: true };
    }
    if (!res.ok) return { ok: false, error: `It answered HTTP ${res.status}.` };
    await res.json();
    return { ok: true };
  } catch (err) {
    if (err instanceof SyntaxError) return { ok: false, error: "It answered, but not like Piper's server." };
    return { ok: false, error: "Nothing answers there. Start it, or check the address." };
  }
}
