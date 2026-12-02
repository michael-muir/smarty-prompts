// Voice (#36), against emulators of whisper.cpp's server, Piper's HTTP server and OpenAI-compatible audio: local
// speech by default, the hosted one only with a key, per-bot settings, routes, a voice turn, and drift.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { BotRegistry } from "../src/bots.ts";
import { LocalFolderComputers } from "../src/computer.ts";
import { Gateway } from "../src/gateway.ts";
import { createHttpServer } from "../src/http.ts";
import { Credentials, MemoryKeyStore } from "../src/keys.ts";
import { FakeProvider } from "../src/providers/fake.ts";
import { MemorySecretStore } from "../src/secrets.ts";
import { TranscriptStore } from "../src/transcript.ts";
import { localSpeech, parsePiperVoices, parseWhisper } from "../src/voice/local.ts";
import { openAISpeech, parseTranscription } from "../src/voice/openai.ts";
import { VoiceSettingsStore } from "../src/voice/settings.ts";
import { OPENAI_VOICE_SECRET, type SpeechProvider, type SpeechProviderId } from "../src/voice/types.ts";
import { OpenAIAudioEmulator, PiperEmulator, RECORDED, silentWav, WhisperEmulator } from "./emulators/speech/server.ts";

const KEY = "sk-voice-0123456789abcdef";
const whisper = new WhisperEmulator();
const piper = new PiperEmulator();
const hosted = new OpenAIAudioEmulator(KEY);
let whisperUrl = "";
let piperUrl = "";
let hostedUrl = "";
const dirs: string[] = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "smarty-voice-"));
  dirs.push(d);
  return d;
};
before(async () => {
  whisperUrl = await whisper.start();
  piperUrl = await piper.start();
  hostedUrl = await hosted.start();
});
after(async () => {
  await whisper.stop();
  await piper.stop();
  await hosted.stop();
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const signal = () => new AbortController().signal;
const local = () => localSpeech({ whisperUrl: () => whisperUrl, piperUrl: () => piperUrl });

async function readAll(stream: ReadableStream<Uint8Array>): Promise<{ bytes: Buffer; pieces: number }> {
  const parts: Uint8Array[] = [];
  for await (const p of stream) parts.push(p);
  return { bytes: Buffer.concat(parts), pieces: parts.length };
}

test("voice: local transcribes through whisper.cpp", async () => {
  whisper.text = undefined;
  const r = await local().transcribe(silentWav(), { mimeType: "audio/wav", language: "en" }, signal());
  assert.match(r.text, /^And so my fellow Americans/);
  assert.deepEqual(whisper.calls.at(-1), {
    file: `audio/wav:${silentWav().length}`,
    temperature: "0.0",
    response_format: "json",
    language: "en",
  });
  await local().transcribe(silentWav(), { mimeType: "audio/wav" }, signal());
  assert.equal(whisper.calls.at(-1)?.language, "auto");
});

test("voice: local speaks through Piper, streamed, speed as length_scale", async () => {
  const out = await local().speak("Hello there", { voice: "en_US-lessac-medium", speed: 1.25 }, signal());
  assert.equal(out.contentType, "audio/wav");
  const { bytes, pieces } = await readAll(out.body);
  assert.equal(bytes.subarray(0, 4).toString("latin1"), "RIFF");
  assert.ok(pieces > 1, "the audio arrives in pieces");
  assert.deepEqual(piper.calls.at(-1), { text: "Hello there", voice: "en_US-lessac-medium", length_scale: 0.8 });
});

test("voice: voices come from Piper; languages start with Auto-detect", async () => {
  assert.deepEqual(await local().voices(signal()), [
    { id: "en_US-lessac-medium", name: "Lessac", language: "en_US", description: "English, United States, medium" },
  ]);
});

test("voice: an unreachable engine says to start it", async () => {
  const down = localSpeech({ whisperUrl: () => "http://127.0.0.1:1", piperUrl: () => "http://127.0.0.1:1" });
  await assert.rejects(down.transcribe(silentWav(), { mimeType: "audio/wav" }, signal()), /Start it/);
  await assert.rejects(down.speak("hi", { speed: 1 }, signal()), /Couldn't reach the local text-to-speech/);
});

test("voice: openai is off without a key, and works with one", async () => {
  assert.equal(openAISpeech({ key: () => undefined }).enabled(), false);
  const p = openAISpeech({ key: () => KEY, baseUrl: `${hostedUrl}/v1` });
  assert.equal(p.enabled(), true);
  assert.equal(
    (await p.transcribe(silentWav(), { mimeType: "audio/wav", language: "fr" }, signal())).text.length > 0,
    true,
  );
  assert.equal(hosted.calls.at(-1)?.fields.model, "whisper-1");
  assert.equal(hosted.calls.at(-1)?.fields.language, "fr");
  const spoken = await p.speak("Bonjour", { voice: "nova", speed: 1.5 }, signal());
  await readAll(spoken.body);
  assert.deepEqual(hosted.calls.at(-1)?.fields, {
    model: "tts-1",
    input: "Bonjour",
    voice: "nova",
    speed: "1.5",
    response_format: "wav",
  });
  const wrong = openAISpeech({ key: () => "sk-wrong", baseUrl: `${hostedUrl}/v1` });
  await assert.rejects(wrong.transcribe(silentWav(), { mimeType: "audio/wav" }, signal()), /Incorrect API key/);
});

async function setup() {
  const dataDir = tempDir();
  const bots = new BotRegistry(dataDir, [
    { id: "nova", name: "Nova", provider: "fake", avatar: { shape: "star", color: "violet" } },
  ]);
  const store = new TranscriptStore(dataDir);
  const providers = new Map([["fake" as const, new FakeProvider(1)]]);
  const gateway = new Gateway(bots, store, providers, new LocalFolderComputers(dataDir));
  const secrets = new MemorySecretStore();
  const settings = new VoiceSettingsStore(dataDir);
  settings.update({ whisperUrl, piperUrl }, false);
  const server = createHttpServer({
    gateway,
    bots,
    store,
    providers,
    credentials: new Credentials(new MemoryKeyStore(), {}),
    voice: {
      settings,
      secrets,
      providers: new Map<SpeechProviderId, SpeechProvider>([
        [
          "local",
          localSpeech({ whisperUrl: () => settings.get().whisperUrl, piperUrl: () => settings.get().piperUrl }),
        ],
        ["openai", openAISpeech({ key: () => secrets.get(OPENAI_VOICE_SECRET), baseUrl: `${hostedUrl}/v1` })],
      ]),
    },
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  return { server, base, bots, store, secrets, settings };
}

test("voice: a bot's voice settings are saved and used; routes list voices and languages", async () => {
  const { server, base, bots } = await setup();
  const call = (method: string, path: string, body?: unknown) =>
    fetch(base + path, {
      method,
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  try {
    assert.equal((await call("PATCH", "/bots/nova", { voice: { speed: 3 } })).status, 400);
    assert.equal((await call("PATCH", "/bots/nova", { voice: { language: "xx" } })).status, 400);
    const ok = await call("PATCH", "/bots/nova", {
      voice: { voice: "en_US-lessac-medium", speed: 1.25, language: "en" },
    });
    assert.equal(ok.status, 200);
    assert.deepEqual(bots.get("nova")?.voice, { voice: "en_US-lessac-medium", speed: 1.25, language: "en" });

    const spoken = await call("POST", "/voice/speak", { text: "Hi", botId: "nova" });
    assert.equal(spoken.headers.get("content-type"), "audio/wav");
    assert.equal(
      Buffer.from(await spoken.arrayBuffer())
        .subarray(0, 4)
        .toString("latin1"),
      "RIFF",
    );
    assert.deepEqual(
      piper.calls.at(-1),
      { text: "Hi", voice: "en_US-lessac-medium", length_scale: 0.8 },
      "the bot's voice and speed",
    );

    const voices = (await (await call("GET", "/voice/voices")).json()) as {
      provider: string;
      voices: { id: string }[];
    };
    assert.equal(voices.provider, "local");
    assert.deepEqual(
      voices.voices.map((v) => v.id),
      ["en_US-lessac-medium"],
    );
    const langs = (await (await call("GET", "/voice/languages")).json()) as { languages: { code: string }[] };
    assert.equal(langs.languages[0]?.code, "auto");

    assert.equal((await call("PUT", "/voice/settings", { provider: "openai" })).status, 400, "needs its key first");
    assert.equal((await call("PUT", "/voice/keys/openai", { key: KEY })).status, 200);
    assert.equal((await call("PUT", "/voice/settings", { provider: "openai" })).status, 200);
    const hostedVoices = (await (await call("GET", "/voice/voices")).json()) as { provider: string };
    assert.equal(hostedVoices.provider, "openai");
    const settings = await (await call("GET", "/voice/settings")).text();
    assert.ok(!settings.includes(KEY), "the key is never sent back");
    assert.equal((await call("DELETE", "/voice/keys/openai")).status, 204);
    assert.equal(((await (await call("GET", "/voice/settings")).json()) as { provider: string }).provider, "local");
    assert.equal((await call("PATCH", "/bots/nova", { voice: null })).status, 200);
    assert.equal(bots.get("nova")?.voice, undefined);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("voice: a voice turn becomes a normal message with the same run", async () => {
  const { server, base, store } = await setup();
  try {
    whisper.text = "hello";
    const res = await fetch(`${base}/bots/nova/voice?language=en`, {
      method: "POST",
      headers: { "content-type": "audio/wav" },
      body: new Uint8Array(silentWav()),
    });
    assert.equal(res.status, 202);
    const body = (await res.json()) as { text: string; entryId: string };
    assert.equal(body.text, "hello");
    await new Promise((r) => setTimeout(r, 200));
    const entries = store.list("nova");
    const sent = entries.find((e) => e.id === body.entryId);
    assert.deepEqual(sent?.body, { kind: "user_message", text: "hello" });
    assert.ok(
      entries.some((e) => e.body.kind === "run"),
      "it started a normal run",
    );
    assert.equal(whisper.calls.at(-1)?.language, "en");
    const wrongType = await fetch(`${base}/voice/transcribe`, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "x",
    });
    assert.equal(wrongType.status, 403, "only audio/* or JSON bodies are accepted");
  } finally {
    whisper.text = undefined;
    await new Promise<void>((r) => server.close(() => r()));
  }
});

// ---------- drift: our parsers read the recorded answers, and the emulators send nothing they don't ----------

test("voice emulator drift: whisper.cpp, Piper and OpenAI audio", async () => {
  assert.match(parseWhisper(RECORDED.whisper.inference), /fellow Americans/);
  assert.equal(parsePiperVoices(RECORDED.piper.voices)[0]?.language, "en_US");
  assert.match(parseTranscription(RECORDED.openai.transcription), /wildest idea/);
  const form = new FormData();
  form.set("file", new Blob([new Uint8Array(silentWav())], { type: "audio/wav" }), "a.wav");
  const got = await (await fetch(`${whisperUrl}/inference`, { method: "POST", body: form })).json();
  assert.deepEqual(Object.keys(got as object), Object.keys(RECORDED.whisper.inference as object));
  const voices = await (await fetch(`${piperUrl}/voices`)).json();
  assert.deepEqual(voices, RECORDED.piper.voices);
});

test("voice: the check says which engine answers", async () => {
  const { server, base } = await setup();
  const check = async (body: unknown) =>
    (await (
      await fetch(`${base}/voice/check`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })
    ).json()) as { whisper: { ok: boolean; error?: string }; piper: { ok: boolean; error?: string } };
  try {
    assert.deepEqual(await check({}), { whisper: { ok: true }, piper: { ok: true } }, "the saved addresses");
    const down = await check({ whisperUrl: "http://127.0.0.1:1", piperUrl: "http://127.0.0.1:1" });
    assert.equal(down.whisper.ok, false);
    assert.match(down.piper.error ?? "", /Nothing answers there/);
    const notPiper = await check({ piperUrl: whisperUrl });
    assert.equal(notPiper.piper.ok, false, "whisper.cpp at Piper's address isn't Piper");
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
