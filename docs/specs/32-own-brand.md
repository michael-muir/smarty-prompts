# #32 Own product name, mascot and copy before release

Issue: #32 · Milestone: Phase 5 · Local executor · Gate E

## Goal

What ships is ours. The layout may follow the reference, but the name, mascot, art and copy may not be Grok Bot's.

## Decisions (owner, 2026-11-29)

- **The name:** SmartyPrompts. The main bot is SmartyPrompt.
- **The mascot:** our own bot faces and their animation (Phase 3). No Grok Bot art.

## Where things stand

- **The name is in place.** `productName` is SmartyPrompts, as are the window title and the onboarding wordmark.
  Bots are SmartyPrompt and the bots the user makes.
- **No art is copied.** The app ships no image, font or sound files: its faces, icons and wordmark are inline SVG
  and CSS.
- **"Grok Bot" is still in shipped code:**
  - In comments that cite the reference app. These are reworded to "the reference app".
  - In migration code that must keep the old literal names: settings from `grokbot-clone-app`, keychain service
    `grokbot-clone`, and the old main bot `grok-bot` / "Grok Bot". These lines are marked `legacy-name:`, saying
    why they stay. They only read old data and are never shown.
  - In "xAI Grok", the label of xAI's public API provider. That's the provider's own name for its model, used as
    the ground rules allow, and it isn't "Grok Bot".

## The check (`app/test/brand.test.ts`)

This runs with `npm run verify`, so it holds for every change.

1. **The name.** No file in `app/src`, `server/src` or `container/` matches `grok[ _-]?bot`, whatever the case,
   except on a line marked `legacy-name:` or the line just after one (the mark is a comment above the code).
2. **The art.** No file in those folders, or in the built app (`app/out`, when it's there), is byte-for-byte a file
   from `reference/` or `design/`.
3. **The reference stays out.** The app's build inputs (`electron.vite.config.ts`, `package.json`) don't name
   `reference/` or `design/`, so packaging (#46) can't pick them up by accident. #46 adds the same check on the
   packaged app.

## Test plan

| Task | Shown by |
| --- | --- |
| Pick a name | Decided by the owner (above); `productName` and the window title already use it |
| Replace mascot, art and copy | No Grok Bot art ships (`brand.test.ts`, the art check); copy is ours (comments reworded; the name check) |
| Check that no Grok Bot assets ship | `brand.test.ts`; #46 runs the same check on the installer's files |
