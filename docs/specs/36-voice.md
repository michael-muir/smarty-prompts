# #36 Voice chat (server side)

Issue: #36 · Milestone: Phase 7 · Design: TRD §2.9

## Goal

A person can talk to a bot and hear it answer, with no third-party service: speech to text and text to speech run
on local engines. A voice turn is a normal agent turn, with the same tools, cards and approvals. Hosted speech is
optional and off until a key is saved.

## Scope

- In:
  - a `SpeechProvider` interface;
  - the local provider (whisper.cpp server for speech to text, the Piper HTTP server for text to speech);
  - an optional OpenAI-compatible hosted provider;
  - voice settings per bot (voice, speed, language) and for the account (which provider, the local servers'
    addresses);
  - `/api/v1` routes: transcribe, speak (streamed audio), voice and language lists, and a voice turn;
  - offline emulators of the three HTTP interfaces, with recorded fixtures and drift tests.
- Out:
  - starting and downloading the local engines (the owner runs them as processes or containers; a later change
    can manage them like bot containers);
  - realtime speech-to-speech;
  - the voice picker, mic and playback UI (agent A, through the Platform bridge);
  - mapping our own voice names onto provider voices before release (#32).

## The engines' real interfaces (read 2026-12-01)

- **whisper.cpp server** (`whisper-server`, latest release v1.9.6):
  - starts with `whisper-server -m <model> --host 127.0.0.1 --port 8080`;
  - `POST /inference` takes multipart fields `file` (WAV), `temperature`, `response_format=json` and `language`
    (a code, or `auto`);
  - it answers `{"text": "…"}`.
- **Piper HTTP server** (`piper-tts[http]`, `python3 -m piper.http_server -m <voice> --port 5000`, latest
  release v1.8.0):
  - `POST /synthesize {text, voice?, speaker?, length_scale?, noise_scale?, noise_w_scale?}` returns
    `audio/wav`;
  - `GET /voices` returns `{"<voice name>": <voice config>}`, where each config has
    `language {code, family, region, name_native, name_english, country_english}`,
    `audio {sample_rate, quality}`, `num_speakers` and `dataset`;
  - speaking speed is `length_scale`, where smaller is faster, so speed 1.25x maps to `length_scale = 0.8`.
- **OpenAI-compatible audio** (optional):
  - `POST /v1/audio/transcriptions` takes multipart fields `file` and `model` (and `language`), and answers
    `{"text"}`;
  - `POST /v1/audio/speech {model, input, voice, speed, response_format: "wav"}` answers with audio;
  - the voice list is fixed by the service.

No new dependency: `fetch`, `FormData` and `Blob` are built into Node.

## Design

```ts
interface SpeechVoice { id: string; name: string; language?: string; description?: string }
interface SpeechLanguage { code: string; name: string }
interface SpeechProvider {
  readonly id: "local" | "openai";
  enabled(): boolean;
  transcribe(audio: Uint8Array, opts: { mimeType: string; language?: string }, signal: AbortSignal): Promise<{ text: string; language?: string }>;
  speak(text: string, opts: { voice?: string; speed: number }, signal: AbortSignal): Promise<{ contentType: string; body: ReadableStream<Uint8Array> }>;
  voices(signal: AbortSignal): Promise<SpeechVoice[]>;
  languages(): SpeechLanguage[];
}
```

### Providers

- **`local`:** on by default.
  - Its addresses come from `voice-settings.json`, defaulting to `http://127.0.0.1:8080` (whisper) and
    `http://127.0.0.1:5000` (Piper). Only http(s) addresses are accepted.
  - When an engine can't be reached, the error says to start it. Nothing falls back to a hosted service.
  - The languages are whisper's; voices come from Piper's `/voices`.
- **`openai`:** opt-in. It is on only when a key is saved in the secret store (`voice:openai`), and it uses
  `whisper-1` and `tts-1`.

Common rules:

- Audio is capped at 25 MB.
- Text to speak is capped at 4,000 characters.
- Each call has a 60-second timeout plus the request's `AbortSignal`.
- The speak route streams the engine's audio through to the client without buffering it.

### Settings

- **Per bot:** `Bot.voice?: { voice?: string; speed?: number; language?: string }`.
  - `speed` must be between 0.5 and 2.
  - `language` is a code, or `"auto"`.
  - It is set through `PATCH /bots/:id {voice}`; `null` clears it.
- **Account:** `voice-settings.json` holds `{ provider: "local" | "openai", whisperUrl, piperUrl }`.

### A voice turn

`POST /bots/:id/voice {audio}` transcribes with the bot's language and then sends the text through the normal
`sendMessage`. It answers `{text, entryId}`.

- Tools, cards, approvals and transcript entries are exactly those of a typed message.
- The reply is spoken by the client calling `/voice/speak` on the bot's reply, so the transcript stays the record.

### Routes (also without the prefix)

| Route | What |
| --- | --- |
| `GET /voice/settings`, `PUT /voice/settings {provider?, whisperUrl?, piperUrl?}` | Account voice settings; `openai` only when its key is saved |
| `PUT /voice/keys/openai {key}`, `DELETE` | The hosted key, to the secret store, never sent back |
| `GET /voice/voices` | The current provider's voices |
| `GET /voice/languages` | `auto` first, then the provider's languages |
| `POST /voice/transcribe?language=` with an audio body | `{text, language?}` |
| `POST /voice/speak {text, botId?, voice?, speed?}` | Streamed audio; the bot's voice and speed fill what isn't given |
| `POST /bots/:id/voice?language=` with an audio body | Transcribe, then a normal turn: `{text, entryId}` |

## Test plan

| Check | Shown by |
| --- | --- |
| Local speech to text through whisper.cpp's `/inference` | `voice: local transcribes through whisper.cpp` (emulator checks the multipart fields) |
| Local text to speech through Piper, streamed, speed as `length_scale` | `voice: local speaks through Piper, streamed` |
| Voices from the provider, languages with Auto-detect | `voice: voices come from Piper; languages start with Auto-detect` |
| Hosted provider is off until a key is saved | `voice: openai is off without a key, and works with one` |
| Per-bot voice, speed and language stored and used | `voice: a bot's voice settings are saved and used` |
| A voice turn is a normal turn | `voice: a voice turn becomes a normal message with the same run` |
| Engine down gives a clear error, no hosted fallback | `voice: an unreachable engine says to start it` |
| Emulators and drift | `voice emulator drift: whisper.cpp, Piper and OpenAI audio` |

## Risks and open questions

- The emulators' recorded answers are taken from the engines' docs and source, not captured from running
  engines. The owner can replace them with real captures.
