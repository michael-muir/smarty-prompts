# #121 Prompt history with the arrow keys

Issue: #121 · Milestone: Phase 6 · Requirements: owner request (2026-11-29)

## Goal

Up and Down in the message box bring back prompts already sent in this chat, like a terminal's history, so a
prompt can be sent again or changed without retyping it.

## Scope

- In: recall in the composer of a bot's chat and of a thread; a line on the keyboard shortcuts sheet.
- Out: keeping history on disk across app restarts (the transcript already holds every sent prompt); history
  shared between chats; a search over past prompts (the search palette does that).

Grok Bot's shortcut sheet (`reference/dom/25-shortcuts.txt`) has no prompt recall; its Alt+↑/↓ switches bots,
and ours too, so plain ↑/↓ is free.

## Design

New pure module `app/src/renderer/src/chat/prompt-history.ts`:

- A per-chat list (keyed like drafts, by `draftKey`) held in memory while the app is open. `remember(key, text)`
  appends a sent prompt, skipping a repeat of the newest, and keeps the last 100.
- `browse(history, state, current, direction)` is the step. `state` is `{ index, saved, shown }` while browsing:
  `index` counts back from the newest (0), `saved` is the text that was being written when browsing started, and
  `shown` is the entry in the field. If the field no longer holds `shown` (the user edited it), browsing has
  ended and the edited text is the draft. Up past the oldest does nothing. Down past the newest puts `saved`
  back and ends browsing. Down while not browsing does nothing.
- `onEdge(text, start, end, direction, browsing)`: no selection, and Down only on the last line (no line break
  after the caret). Up only on the first line, and then only on an empty field, a recalled prompt, or with the
  caret at the very start: a long prompt that wraps has no line break, so Up there moves up a row as usual and
  the next Up, from the start, recalls.
- Where browsing got to is kept per chat in the module (`browsingFor` / `setBrowsing`), not in the composer,
  which remounts on every bot or thread switch: leaving mid-browse and coming back, Down still brings the draft
  back.

`Composer.tsx` calls these on ArrowUp/ArrowDown with no modifier and no IME composition. When a step returns
text, the key's default is prevented, the text becomes the draft (so it's kept as other drafts are), and the
caret goes to the end. A successful send calls `remember`; browsing ends by itself once the field no longer
holds the entry shown.

## Interfaces

```ts
export interface Browsing { index: number; saved: string; shown: string }
export function historyFor(key: string): readonly string[];
export function remember(key: string, text: string): void;
export function onEdge(text: string, start: number, end: number, direction: "up" | "down", browsing: boolean): boolean;
export function browsingFor(key: string): Browsing | undefined;
export function setBrowsing(key: string, state: Browsing | undefined): void;
export function browse(
  history: readonly string[],
  state: Browsing | undefined,
  current: string,
  direction: "up" | "down",
): { text: string; state: Browsing | undefined } | undefined;
```

`SHORTCUTS` gains `{ label: "Previous / next prompt", hint: "In the message box", section: "Chat", keys: [["↑"], ["↓"]] }`.

## Test plan

| Acceptance criterion (from the issue) | Shown by |
| --- | --- |
| Up on the first line shows the previous prompt; each Up goes older | `prompt history: Up steps back through sent prompts` |
| Down on the last line goes newer; past the newest the draft comes back | `prompt history: Down steps forward and puts the draft back` |
| Editing a recalled prompt makes it the new draft | `prompt history: an edited entry ends browsing and is kept` |
| Alt+Up/Down still switch bots; IME left alone | Composer only handles plain arrows (manual check) and `onEdge` tests |
| History lasts while the app is open; repeats kept once | `prompt history: repeats in a row are kept once, and the list is capped` |
| The shortcuts sheet lists it | `shortcuts` test of the list, and the manual check |

Manual check: in `npm run dev`, send three prompts, press Up three times and Down past the newest; type a
multi-line draft and check Up moves within it until the first line; Alt+Up still changes bot.

## Manual check

Done 2026-11-29 in the built app (isolated profile, `fake` bot), driven over CDP:

- Sent "alpha", "beta", "gamma", then typed "my draft". Up ×4: gamma, beta, alpha, alpha (stops at the
  oldest). Down ×4: beta, gamma, "my draft", "my draft" (the draft came back; Down then does nothing).
- After a recall the caret is at the end (gamma, caret 5).
- A two-line draft with the caret on line two: Up moved the caret to line one (no recall); the next Up recalled
  "gamma"; Down brought the two-line draft back unchanged.
- Alt+Up left the field alone.
- After the review fixes (fresh profile): with the caret at the end of "my draft", the first Up only moved the
  caret to the start; then Up ×3 gave gamma, beta, alpha, and Up past the oldest just moved the caret. Down ×3:
  beta, gamma, "my draft". Mid-browse ("gamma" shown), opening the shortcuts sheet and closing it, then Down,
  brought "my draft" back.
- The shortcuts sheet (Ctrl+/) shows "Previous / next prompt · In the message box · ↑ / ↓" under Chat.

## Risks and open questions

- A recalled prompt that wraps: Up steps to an older prompt rather than up a row, as a terminal does; Down
  brings the draft back.
