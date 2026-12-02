// Mic and playback in a browser engine (#36), for the desktop and web shells: records with MediaRecorder, then
// hands the gateway 16 kHz mono 16-bit WAV (what whisper.cpp reads); plays audio from a blob URL.
import type { AudioControls, AudioRecording } from "../../../contracts/src/platform.ts";

export const SPEECH_RATE = 16_000;

/** Averages channels and resamples by linear interpolation: plenty for speech going to a recognizer. */
export function toMono16k(channels: readonly Float32Array[], rate: number): Float32Array {
  const first = channels[0];
  if (!first || first.length === 0) return new Float32Array(0);
  const mono = new Float32Array(first.length);
  for (const ch of channels)
    for (let i = 0; i < mono.length; i++) mono[i] = (mono[i] ?? 0) + (ch[i] ?? 0) / channels.length;
  if (rate === SPEECH_RATE) return mono;
  const length = Math.max(1, Math.round((mono.length * SPEECH_RATE) / rate));
  const out = new Float32Array(length);
  const step = (mono.length - 1) / Math.max(1, length - 1);
  for (let i = 0; i < length; i++) {
    const at = i * step;
    const lo = Math.floor(at);
    const hi = Math.min(mono.length - 1, lo + 1);
    const t = at - lo;
    out[i] = (mono[lo] ?? 0) * (1 - t) + (mono[hi] ?? 0) * t;
  }
  return out;
}

/** 16-bit PCM WAV of mono samples in [-1, 1]. */
export function encodeWav(samples: Float32Array, rate = SPEECH_RATE): Uint8Array {
  const data = samples.length * 2;
  const buf = new ArrayBuffer(44 + data);
  const v = new DataView(buf);
  const text = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i));
  };
  text(0, "RIFF");
  v.setUint32(4, 36 + data, true);
  text(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  text(36, "data");
  v.setUint32(40, data, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i] ?? 0));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Uint8Array(buf);
}

/** The mic and speakers through the page's own APIs (Electron's renderer, or a browser). */
export function browserAudio(): AudioControls {
  return {
    async record(): Promise<AudioRecording> {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data);
      };
      const ended = new Promise<void>((resolve) => {
        recorder.onstop = () => resolve();
      });
      recorder.start();
      const release = () => {
        for (const track of stream.getTracks()) track.stop();
      };
      return {
        async stop() {
          if (recorder.state !== "inactive") recorder.stop();
          await ended;
          release();
          const blob = new Blob(chunks, { type: recorder.mimeType });
          const context = new AudioContext();
          try {
            const decoded = await context.decodeAudioData(await blob.arrayBuffer());
            const channels = Array.from({ length: decoded.numberOfChannels }, (_, i) => decoded.getChannelData(i));
            return { data: encodeWav(toMono16k(channels, decoded.sampleRate)), mimeType: "audio/wav" };
          } finally {
            void context.close();
          }
        },
        cancel() {
          if (recorder.state !== "inactive") recorder.stop();
          release();
        },
      };
    },
    play(data, mimeType) {
      const url = URL.createObjectURL(new Blob([new Uint8Array(data)], { type: mimeType }));
      const audio = new Audio(url);
      const done = new Promise<void>((resolve) => {
        const finish = () => {
          URL.revokeObjectURL(url);
          resolve();
        };
        audio.onended = finish;
        audio.onerror = finish;
        audio.onpause = () => {
          if (audio.currentTime < audio.duration) finish();
        };
      });
      audio.play().catch((err: unknown) => console.warn("Couldn't play the audio:", err));
      return { done, stop: () => audio.pause() };
    },
  };
}
