# #129 Show the app's version in Settings

Issue: #129 · Found in the rc.1 → rc.2 update check (#46)

## Goal

Anyone can see which SmartyPrompts version is running, on every system.

## Scope

- In: an About section in Settings › General with the version.
- Out: release notes, a "check for updates" button.

## Design

- `CHANNELS.version` (`app:version`): the renderer asks main for `app.getVersion()`. Main only answers the app's
  own page, as it does for every channel. `DesktopApi.version(): Promise<string>`.
- `IpcDeps.version` is the string, and `index.ts` passes `app.getVersion()`. The review runs Electron on its own
  script, where `app.getVersion()` is Electron's, so its fixtures read the app's `package.json` instead.
- `App.tsx` reads it once at start and passes it to `GeneralPage`. The page ends with an **About** section, whose
  single row "Version" shows the number with `.settings-value` (the same style as the other read-only values).
- `versionText(version)` in `settings-state.ts`: the number, "…" while it's still being read, or "Unknown" if reading
  it failed.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Settings › General shows the running version | `settings-pages.test.ts` (`versionText`); the review's General screen; manual check in the app |
| The version comes through the checked IPC | The manual check: the page reads it through `window.desktop.version()`, which main answers only for its own page |

## Manual check (2026-11-29, Windows)

- **Review:** Settings › General ends with About › Version "0.1.0-rc.2". The first try showed "45.3.0", Electron's
  version, because the review runs Electron on its own script; its fixtures now read the app's `package.json`.
- **Smoke launch:** `smoke: ok 2 bots`.
- The packaged app's `app.getVersion()` is the installer's version. The installed rc.2 is listed by Windows as
  "SmartyPrompts 0.1.0-rc.2", which is the same number.

## Risks and open questions

- None.
