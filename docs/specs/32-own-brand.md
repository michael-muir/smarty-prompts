# #32 Own product name, mascot and copy before release

Issue: #32 · Milestone: Phase 5 · Local executor · Gate E

## Goal

What ships is ours. The layout may follow the reference, but the name, mascot, art and copy may not be Grok Bot's.

## Decisions (owner, 2026-11-28)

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

This runs with `npm run verify`, so it holds for every change. It finds the repo from its own file, so it checks the
same files wherever it's run from.

1. **The folders.** `app/src`, `server/src` and `container/` exist. A check of nothing can't pass.
2. **The name.** No line in those folders matches `grok[ _-]?bot` or a bare `grok`, whatever the case, apart from
   "xAI Grok". The exception is a line just under a comment, alone on its own line, of the form
   `// legacy-name: <why>`.
3. **The art.** No file in those folders, or in the built app (`app/out`, when it's there), is byte-for-byte a
   tracked file from `reference/` or `design/`. Untracked local output there, such as browser profiles, is skipped.
   The built-app part only covers a build that's present and current, and Vite may inline or transform assets; rule
   4 is what reliably keeps reference files out.
4. **No path in.** No shipped source, and neither of the app's build inputs (`electron.vite.config.ts`,
   `package.json`), contains a path into `reference/` or `design/`. Without one, the bundler can't pull a reference
   file in. #46 repeats checks 2 and 3 on the packaged app.

## Test plan

| Task | Shown by |
| --- | --- |
| Pick a name | Decided by the owner (above); `productName` and the window title already use it |
| Replace mascot, art and copy | No Grok Bot art ships (`brand.test.ts`, the art check); copy is ours (comments reworded; the name check) |
| Check that no Grok Bot assets ship | `brand.test.ts`; #46 runs the same check on the installer's files |
