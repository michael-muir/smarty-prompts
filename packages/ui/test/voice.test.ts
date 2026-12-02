// The voice UI's pure parts (#36): WAV encoding and resampling, labels, the composer's button, and reply text.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { TranscriptEntry } from "../../contracts/src/index.ts";
import { encodeWav, SPEECH_RATE, toMono16k } from "../src/voice/audio.ts";
import { replyTo } from "../src/voice/use-spoken-reply.ts";
import { clampSpeed, composerAction, languageLabel, speedLabel, voiceRowLabel } from "../src/voice/voice-state.ts";

test("voice ui: encodeWav writes 16 kHz mono PCM", () => {
  const wav = Buffer.from(encodeWav(new Float32Array([0, 1, -1, 0.5])));
  assert.equal(wav.subarray(0, 4).toString("latin1"), "RIFF");
  assert.equal(wav.subarray(8, 16).toString("latin1"), "WAVEfmt ");
  assert.equal(wav.readUInt16LE(22), 1, "mono");
  assert.equal(wav.readUInt32LE(24), SPEECH_RATE);
  assert.equal(wav.readUInt16LE(34), 16, "16-bit");
  assert.equal(wav.readUInt32LE(40), 8, "four samples");
  assert.deepEqual([wav.readInt16LE(44), wav.readInt16LE(46), wav.readInt16LE(48)], [0, 32767, -32768]);
});

test("voice ui: resample keeps the length right and averages channels", () => {
  const second = new Float32Array(48_000).fill(0.5);
  assert.equal(toMono16k([second, second], 48_000).length, 16_000);
  const mixed = toMono16k([new Float32Array([1, 1]), new Float32Array([0, 0])], SPEECH_RATE);
  assert.deepEqual([...mixed], [0.5, 0.5]);
  assert.equal(toMono16k([], 44_100).length, 0);
});

test("voice ui: speed shows as 1.0x; the rows show name, speed and language", () => {
  assert.equal(speedLabel(1), "1.0x");
  assert.equal(speedLabel(1.25), "1.25x");
  assert.equal(clampSpeed(3), 2);
  assert.equal(clampSpeed(1.03), 1.05);
  const voices = [{ id: "en_US-lessac-medium", name: "Lessac" }];
  assert.equal(voiceRowLabel(voices, "en_US-lessac-medium", 1), "Lessac 1.0x");
  assert.equal(voiceRowLabel(voices, undefined, 1.5), "Default 1.5x");
  assert.equal(languageLabel([{ code: "en", name: "English" }], undefined), "Auto-detect");
  assert.equal(languageLabel([{ code: "en", name: "English" }], "en"), "English");
});

test("voice ui: the primary button is Voice when empty, Send with text, Stop while busy", () => {
  assert.equal(composerAction({ draft: "", busy: false, voice: true }), "voice");
  assert.equal(composerAction({ draft: "  ", busy: false, voice: true }), "voice");
  assert.equal(composerAction({ draft: "hi", busy: false, voice: true }), "send");
  assert.equal(composerAction({ draft: "", busy: true, voice: true }), "stop");
  assert.equal(composerAction({ draft: "", busy: false, voice: false }), "send", "no voice: Send, as before");
});

const entry = (id: string, body: TranscriptEntry["body"], runId?: string): TranscriptEntry => ({
  seq: 0,
  updatedSeq: 0,
  id,
  botId: "b",
  body,
  ...(runId ? { runId } : {}),
  createdAt: 0,
  updatedAt: 0,
});

test("voice ui: the reply to a voice turn is its run's text, once the run has finished", () => {
  const asked = entry("u1", { kind: "user_message", text: "hello" }, "r1");
  const reply = entry("a1", { kind: "assistant_text", text: "Hi there.", streaming: false }, "r1");
  const running = entry("r1", { kind: "run", provider: "fake", state: "running" });
  assert.equal(replyTo([asked, running, reply], "u1"), undefined, "not yet");
  const done = entry("r1", { kind: "run", provider: "fake", state: "finished" });
  assert.equal(replyTo([asked, done, reply], "u1"), "Hi there.");
  const failed = entry("r1", { kind: "run", provider: "fake", state: "failed" });
  assert.equal(replyTo([asked, failed], "u1"), "", "nothing to say");
});
