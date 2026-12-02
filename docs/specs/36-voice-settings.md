# #36 Voice chat: Settings › Voice

Issue: #36 · Builds on `docs/specs/36-voice.md` (server) and `docs/specs/36-voice-ui.md` (UI, PR #242, which this
is stacked on)

## Goal

The person can see and set up voice in one place:

- which speech provider is used;
- where the two local engines run, and whether they answer;
- the hosted provider's key;
- how to start the local engines.

## Design

- **Settings › Voice page**, in the settings dialog's list. Like the rest of the voice UI, it only appears when
  this device and the gateway have voice, so every other settings capture stays the same. It has these parts:
  - **Provider:** Local (whisper.cpp and Piper on this computer) or OpenAI. OpenAI can only be picked once its
    key is saved.
  - **Speech to text (whisper.cpp):** the address, saved when the field loses focus or on Enter.
  - **Text to speech (Piper):** the same.
  - **Check:** one button checks both engines and shows, for each, "Answering" or the reason it isn't.
  - **OpenAI key:** a password field with Save. The page shows "Saved" when a key is stored, and a Remove
    button. The key is never shown back, and removing it switches the provider back to Local.
  - **Help line:** how to start each engine, with the commands
    `whisper-server -m <model> --host 127.0.0.1 --port 8080` and
    `python3 -m piper.http_server -m <voice> --port 5000`.
- **Server:** `POST /voice/check {whisperUrl?, piperUrl?}` is new. For each engine (the given address, else the
  saved one) it answers `{ok: true}` or `{ok: false, error}`:
  - whisper.cpp counts as answering when its server answers HTTP at its address (it serves a page at `/`);
  - Piper counts as answering when `GET /voices` returns JSON;
  - each check has a 5-second timeout;
  - only http(s) addresses are accepted.
- **Calls:** `voiceSettings`, `setVoiceSettings`, `checkVoice`, `setVoiceKey` and `removeVoiceKey`, each with
  IPC argument checks. The address must be an http(s) URL under 500 characters, and the key is text under 500
  characters.
- **Styling:** the existing settings controls (`Section`, `Row`, `Select`) and tokens only.
- **Review:** a new `settings-voice` scene. It has no reference shot, since the reference app has no such page.

## Test plan

| Check | Shown by |
| --- | --- |
| The check reports each engine, with a reason when it's down | `voice: the check says which engine answers` (server, against the emulators) |
| Settings round-trip, OpenAI needs its key, the key is never sent back | existing `voice: a bot's voice settings…` test, plus the new check test |
| IPC checks the new calls | `ipc: voice settings calls are checked` |
| The page only shows with voice | `review-scenes`: earlier captures unchanged; the new `settings-voice` scene; manual look in `npm run review` |
