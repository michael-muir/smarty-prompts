# #261 Teach a task: recording and skill drafting

Issue: #261 · Milestone: Phase 8 · Design: TRD §7 · Requirements: P-TCH-1, P-TCH-2, FR-TCH-1, FR-TCH-2

## Goal

A person records their screen doing a task once. The gateway shows sampled frames to the computer-use model, which
writes the steps, and the app gets back a draft skill to review. The recording stays on the device, in a temp
folder that is deleted after the skill is saved or the draft is discarded.

## Scope

- In:
  - an optional `Platform.recordScreen` (desktop only), built on Electron's `desktopCapturer`: one frame a second
    to a temp folder, an always-on-top indicator with a Stop button, frames sampled when it stops, the folder
    deleted by `discard()`;
  - which model sees the frames, asked before recording (`GET /bots/:id/teach`);
  - drafting: `POST /bots/:id/teach/draft` sends the sampled frames to the computer-use model and returns a draft
    skill `{name, description, steps}`;
  - saving: `POST /bots/:id/teach/save` writes the reviewed skill through a `SkillSaver` interface;
  - gateway calls `teachInfo`, `teachDraft`, `teachSave` in the shared client.
- Out (and where it goes instead):
  - the overlay, composer menu entry and review card (#264);
  - narration (the person's voice) while recording: later, on top of voice (#36);
  - web and mobile recording: `recordScreen` stays undefined there, and the UI hides Teach a task;
  - the skills store and its `save_skill` tool (#257, agent B). Until it merges, `folderSkillSaver` writes
    `DATA_DIR/skills/<name>/SKILL.md` in the TRD §7 format (front matter `name`, `description`). When #257 merges,
    `main.ts` passes its store as the saver instead and `folderSkillSaver` is removed.

## Design

### Recording (desktop main process)

`app/src/main/teach-recorder.ts` owns one recording at a time:

- `start()` makes `os.tmpdir()/smarty-teach-<random>/`, then every second calls
  `desktopCapturer.getSources({types: ["screen"], thumbnailSize})` (the primary display, long side 1280 px) and
  writes `frame-0001.jpg`, … (JPEG, quality 70). It stops by itself after 10 minutes (600 frames).
- A small always-on-top, frameless window shows a red dot, "Recording", the elapsed time and a Stop button. It is
  the visible indicator while the person works in other apps. Stop there ends the recording just like Stop in the
  app.
- `stop()` ends capture, closes the indicator and returns up to 12 frames sampled evenly across the recording
  (first and last always included), with the length in seconds. The files stay until `discard()`.
- `discard()` deletes the folder. It also runs when a new recording starts, when the main window closes, and (at once) when the app quits; folders a crash left are removed when the app starts.
- A failed capture (for example no screen-recording permission on macOS) stops the recording and rejects `start()`
  or `stop()` with a plain message.

Sampling is a pure function (`sampleIndexes(count, max)`), tested on its own.

The preload exposes `teach.start/stop/discard` and `onTeachStopped` (Stop pressed on the indicator); the renderer
wraps them as `Platform.recordScreen`.

### Drafting (gateway)

`server/src/teach/`:

- `model.ts` resolves the model that sees the frames: the bot's computer-use role (account and bot roles merged),
  else its first main role, else the bot's own model. It must be a Pi preset that reads images; otherwise a
  message says to choose a computer-use model that can see images in Settings › Models.
- `draft.ts` builds one request: a system prompt asking for JSON `{name, description, steps}`, and a user message
  with the person's note (optional), the length, and the frames in order. It calls Pi's `completeSimple` with the
  request's `AbortSignal`, then reads and checks the answer (`parseDraft`): `name` made a slug (lowercase letters,
  digits and hyphens, at most 64), `description` at most 300 characters, 1 to 30 steps of at most 500 characters.
- `routes.ts` handles the three routes. `http.ts` only hands over the request.
- `saver.ts`: the `SkillSaver` interface and `folderSkillSaver`. A skill that exists already is not overwritten
  (409).

Frames are never logged, written by the gateway, or put in a transcript. Only the model named by `teachInfo` sees
them.

## Interfaces

```ts
// packages/contracts/src/platform.ts
export interface ScreenFrames { frames: Uint8Array[]; mimeType: "image/jpeg"; seconds: number; cutShort?: string }
export interface ScreenRecording {
  /** Stop pressed on the on-screen indicator. Returns a function that stops listening. */
  onStopped(listener: () => void): () => void;
  /** Ends it and gives the sampled frames; the files stay until discard(). */
  stop(): Promise<ScreenFrames>;
  /** Deletes the recording's temp folder (after save or cancel). */
  discard(): Promise<void>;
}
Platform.recordScreen?(): Promise<ScreenRecording>;

// packages/contracts/src/gateway-calls.ts (types from server/src/types.ts)
teachInfo: { args: [botId: string]; result: TeachInfo };           // {model: string} | {model: null; reason: string}
teachDraft: { args: [botId: string, frames: Uint8Array[], mimeType: string, seconds: number, note?: string];
              result: { draft: SkillDraft; model: string } };
teachSave: { args: [botId: string, skill: SkillDraft]; result: { name: string } };

// server/src/types.ts
export interface SkillDraft { name: string; description: string; steps: string[] }
```

HTTP (`/api/v1`):

| Route | Body | Answer |
| --- | --- | --- |
| `GET /bots/:id/teach` | | `{model}` or `{model: null, reason}` |
| `POST /bots/:id/teach/draft` | `{frames: base64[], mimeType, seconds, note?}` (at most 16 frames, 16 MB) | `{draft, model}`; 400, 404, 502 |
| `POST /bots/:id/teach/save` | `{name, description, steps}` | 201 `{name}`; 400, 404, 409 |

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Recording with a visible indicator, frames at 1 fps to a temp folder | `teach-recorder.test.ts` (fake capturer: frames written once a second, indicator opened and closed); manual check on Windows |
| Sampled frames described by the computer-use model into steps | `teach.test.ts` "draft sends the frames to the computer-use model" (model emulator counts the images and sees the prompt) |
| Draft skill returned for review | `teach.test.ts` draft route answers `{draft, model}`; `parseDraft` tests |
| Temp files deleted after save or cancel | `teach-recorder.test.ts` "discard deletes the folder", "a new recording deletes the old one" |
| The person is told which model sees the frames | `teach.test.ts` "teach info names the computer-use model" and the no-model reason |

Other tests: a model without image input is refused; a bad answer gives 502 with a plain message; too many frames
or bad base64 give 400; saving twice gives 409; an aborted request stops the model call.

## Risks and open questions

- macOS needs the Screen Recording permission; without it the thumbnails come back blank or capture fails. The
  first recording asks; the error message says where to allow it.
- The indicator window is in the captured frames. It is small and in a corner, and the model is told to ignore it.
- 12 frames can miss quick steps. The note field lets the person fill gaps, and the review card lets them edit.

## Update: the skills store (#268)

Saving now goes through the skills store: the steps become the skill's numbered instructions, a taken name is still a 409, and a skill holding one of the bot's secrets is refused (400). `folderSkillSaver` is gone.
