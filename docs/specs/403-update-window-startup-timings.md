# #403 Updating window and startup timings

Issue: #403 · Milestone: Phase 14 · Requirements: P-TEAM2-7, FR-TEAM2-7 (TRD §13)

## Goal

After "Restart to update" the app never seems to vanish: a small window says it's updating until it quits into the
installer, and Windows shows the installer's own progress. Each startup step is logged with its time, so a slow
first launch after an update can be diagnosed.

## Scope

- In: the "Updating SmartyPrompts…" window; `quitAndInstall(false, true)` on Windows; `[startup] <step> <ms>` lines
  in the app main process and the gateway.
- Out: making the install itself faster (smaller install, Defender exclusions); a window that survives the quit
  (the installer replaces the app's files, so nothing of ours can run during it).

## Design

- `app/src/main/updating-page.ts`: the window's page, free of Electron. Colours from tokens.css (dark and light, a
  test keeps them in step), an indeterminate bar that stops for `prefers-reduced-motion`, no script, a strict CSP.
- `updates.ts`: on install (the `auto` plan: Windows and Linux AppImage) it opens the frameless, always-on-top
  window, hides the app's windows once it has painted, stops the gateway, then calls
  `quitAndInstall(silent, true)` with `installArgs(platform)` from `update-plan.ts`: not silent on Windows (NSIS
  shows its progress), silent elsewhere as before. The window closes with the app. macOS's `notify` plan opens the
  release page and doesn't quit, so it shows no window.
- `server/src/startup-timer.ts`: `startupTimer()` logs `[startup] <step> <ms>`, milliseconds since the process
  began (`performance.now()`), so module loading is counted and steps that finish out of order still read right.
  The app imports it like its other gateway modules.
  - App: `whenReady`, `window created`, `gateway healthy`, `first renderer ready` (the first ready signal).
  - Gateway: `workspace migrate`, `secrets backend`, `container detect`, `providers`, `listen`.

## Interfaces

- `startupTimer(clock?: { now(): number; origin: number; log(line: string): void }): { step(name: string): void }`
- `startupLine(name: string, ms: number): string`
- `installArgs(platform): { silent: boolean; runAfter: true }`
- `updatingHtml(): string`, `UPDATING_TOKENS`, `UPDATING_SIZE`

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Window says "Updating SmartyPrompts…", indeterminate, tokens, reduced motion | `theme.test.ts` "the Updating window (#403)…" |
| Installer non-silent on Windows, silent elsewhere, reopens | `updates.test.ts` "Windows runs the installer…" |
| One `[startup] <step> <ms>` line per step | `server/test/startup-timer.test.ts` |
| The window shows on Restart and stays until quit; NSIS progress appears | Manual check on an installed build (needs a release to update to) |

## Risks and open questions

- With the installer's own UI, Windows may show its progress window over ours for the few seconds before quit; that
  is intended.
- The first launch after an update is still slow (Defender scanning a large install); the logs now show where.
