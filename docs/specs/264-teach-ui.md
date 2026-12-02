# #264 UI: Teach a task overlay and review card

Issue: #264 · Milestone: Phase 8 · Design: TRD §7 · Requirements: P-TCH-1, P-TCH-2 · Builds on #261

## Goal

From the composer's + menu, the person starts teaching the bot a task: they are told which model will see the
screen, record the task once with a visible indicator and a Stop button, then review, edit and save (or discard) the
drafted skill.

## Scope

- In:
  - a + button at the left of the composer, opening a menu with **Teach a task** (reference/screens/09-composer-menu.png,
    the red record dot);
  - the teach overlay, one dialog through four steps: **Start** (what happens, which model sees the frames, an
    optional "What's the task?" note), **Recording** (elapsed time and Stop, in the app, beside the desktop's
    always-on-top pill from #261), **Writing the steps**, and the **review card** (name, description, steps one per
    line; Discard and Save skill);
  - the recording's files are deleted when the skill is saved, the draft discarded, the dialog closed, or the chat
    left;
  - two new review scenes, `teach-start` and `teach-review`.
- Out (and where it goes instead):
  - **Attach files** in the + menu: no attachments yet (later issue);
  - an entry in the bot panel's Suggested list: the panel's Activity tab is #262/#263 (agent C), which can call the
    same `onTeach`;
  - web and mobile: no `recordScreen`, so no + button there.

## Design

- The + button shows only on the desktop (`platform().recordScreen`), in a bot's main chat (not threads or group
  chats), and once `teachInfo` answers for the bot. A gateway without teaching (404) hides it, like voice. This
  keeps every earlier review capture unchanged: the review fixtures answer `teachInfo` only in the teach scenes.
- `packages/ui/src/teach/teach-state.ts` holds the pure parts: the step type, turning the review fields into a
  `SkillDraft` (steps split by line, numbering stripped), and the elapsed-time label.
- `packages/ui/src/teach/TeachDialog.tsx` runs the steps with `platform().recordScreen()` and the `teachDraft` and
  `teachSave` calls. It is a modal dialog (`role="dialog"`, `aria-modal`), with focus kept inside, Escape to cancel
  (not while saving), and focus returned to the + button. During recording the dialog shrinks to a small bar so the
  person can see the app; the bar's Stop has focus.
- Styles in `packages/ui/src/teach/teach.css`, tokens only; the record dot pulses only without
  `prefers-reduced-motion`.

## Interfaces

```ts
// Composer: a new optional prop
onTeach?: () => void; // shows the + button with a Teach a task menu

// packages/ui/src/teach/teach-state.ts
export type TeachStep = "start" | "recording" | "drafting" | "review" | "saving";
export function reviewedDraft(fields: { name: string; description: string; steps: string }): SkillDraft;
export function stepsText(steps: readonly string[]): string;
export function elapsed(seconds: number): string; // "0:07", "12:30"
```

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Start and stop recording from the composer menu | manual check on Windows: + → Teach a task → Start recording → the pill and the in-app bar show, Stop ends it; review scene `teach-start` |
| A recording indicator | the desktop pill (#261) and the in-app bar; manual check with reduced motion on |
| A review card for the drafted skill: edit, save, discard | `teach.test.ts` (`reviewedDraft`, `stepsText`); review scene `teach-review`; manual check: editing a step and saving writes the edited SKILL.md, Discard deletes the temp folder |
| The person is told which model sees the frames | the Start step names it (scene `teach-start`) |
| Keyboard and focus | manual check: + opens with Enter, arrows move in the menu, Tab stays in the dialog, Escape cancels, focus returns to + |

## Risks and open questions

- The + button is new on the composer for desktop chats. It matches the reference, but it only shows when the gateway
  can teach, so captures of other screens don't change.
