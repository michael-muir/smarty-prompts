# #36 Voice chat: the UI

Issue: #36 · Design: reference screens `33-voice`, `34-language`; TRD §2.8–2.9 · Builds on `docs/specs/36-voice.md`
(server side, PR #239, which this is stacked on)

## Goal

The designed voice UI on the desktop:

- the Voice chat card in the bot panel;
- the voice picker, with speed, voices and preview;
- the language dropdown;
- the composer's mic button (dictation) and voice button (a voice turn).

All of it goes through the Platform bridge, so web and mobile can supply their own audio later.

## Scope

- In:
  - `Platform.audio` (mic capture, audio playback) and its desktop implementation;
  - the voice gateway calls;
  - the Voice chat card, picker and language dropdown;
  - the composer buttons;
  - speaking the reply to a voice turn;
  - new review scenes.
- Out:
  - the mobile shell (`mobile/`, agent A);
  - background audio on mobile;
  - realtime speech-to-speech.

## Design

### Platform

`Platform.audio?: AudioControls` is new:

```ts
interface AudioRecording { stop(): Promise<{ data: Uint8Array; mimeType: string }>; cancel(): void }
interface AudioControls {
  record(): Promise<AudioRecording>;                                     // asks for the mic
  play(data: Uint8Array, mimeType: string): { done: Promise<void>; stop(): void };
}
```

- **The shared browser implementation** (`packages/ui/src/voice/audio.ts`):
  - It records with `MediaRecorder`, decodes the recording with Web Audio, resamples it to 16 kHz mono, and
    encodes 16-bit WAV, which is the format whisper.cpp reads.
  - It plays through an `Audio` element from a blob URL.
  - The desktop platform uses it, and so can the web shell.
- **Desktop main process:** it grants the `media` permission (microphone only) to the app's own page, and to
  nothing else.

### Gateway calls

All five new calls go to the #36 routes, and the desktop IPC checks every argument.

- `voiceLanguages(): {code, name}[]`, with `auto` first.
- `voiceVoices(): {provider, voices: {id, name, language?, description?}[]}`.
- `transcribe(audio, mimeType, language?): {text}`.
- `speak(text, botId?, voice?, speed?): {data, mimeType}`. Over IPC the audio comes back whole; replies are
  capped at 4,000 characters.
- `voiceTurn(botId, audio, mimeType, language?): {text, entryId}`.
- `BotPatch.voice` is new.

### UI

The voice UI only shows when the gateway answers `voiceLanguages` and the platform has `audio`. Otherwise
nothing changes, and the existing review captures stay as they are.

- **Bot panel, "Voice chat" card:**
  - The Voice row shows the voice's name and speed (for example "Lessac 1.0x"). The Language row shows the
    language (for example "Auto-detect").
  - Each row is a button that opens its popover. Escape closes it and puts focus back on the row.
- **Voice picker:**
  - A speed slider (0.5x to 2x, steps of 0.05, shown as "1.0x").
  - A grid of the provider's voices: name, description, a play button to preview, and a mark on the selected
    voice. Grok's six names are gone: the voices come from `GET /voice/voices`.
  - The preview speaks "Hi, I'm <bot name>." with that voice and speed.
  - Picking a voice or changing the speed saves it to `bot.voice`.
- **Language dropdown:** Auto-detect first and checked by default, then the provider's languages. Picking one
  saves it.
- **Composer**, in a bot's main chat and threads (not group chats):
  - **Mic button (dictation):** press to record, press again to stop. The words are added to the draft.
  - **Voice button (waveform):** shown in place of Send while the draft is empty. Press to record, press again to
    send a voice turn, which becomes a normal message. Send comes back as soon as there's text.
  - While recording, the button shows a stop state with `aria-pressed`.
- **Spoken reply:** after a voice turn, when that run's reply has finished, it is spoken with the bot's voice
  and speed. Sending a typed message or pressing Stop stops the playback.
- **Styling:** tokens only, focus rings as elsewhere, and no motion under `prefers-reduced-motion`.

### Review

There are two new scenes, `voice` and `language`, compared with `33-voice` and `34-language`. The fixtures
answer the voice calls only in those scenes, so every earlier capture stays the same.

## Test plan

| Check | Shown by |
| --- | --- |
| WAV encoding and resampling | `voice ui: encodeWav writes 16 kHz mono PCM`, `voice ui: resample keeps the length right` |
| Composer button states | `voice ui: the primary button is Voice when empty, Send with text, Stop while busy` |
| Labels | `voice ui: speed shows as 1.0x; the voice row shows name and speed` |
| IPC checks the new calls | `ipc: voice calls are checked (audio size, types)` |
| Desktop grants only the mic, only to the app's page | `media permission: only media, only the own page` |
| Designed screens | Manual: `npm run review`, the `voice` and `language` scenes beside `33-voice` and `34-language`; keyboard and focus checked by hand |
