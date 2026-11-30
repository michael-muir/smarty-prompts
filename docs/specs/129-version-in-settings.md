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
- `IpcDeps.version` is the string, and `index.ts` passes `app.getVersion()`. The review fixtures answer the same way.
- `App.tsx` reads it once at start and passes it to `GeneralPage`. The page ends with an **About** section, whose
  single row "Version" shows the number with `.settings-value` (the same style as the other read-only values).
- `versionText(version)` in `settings-state.ts`: the number, or "…" while it's still being read.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Settings › General shows the running version | `settings-pages.test.ts` (`versionText`); the review's General screen; manual check in the app |
| The version comes through the checked IPC | `ipc.test.ts`: the new channel is in `CHANNELS`; the manual check |

## Manual check

TBD

## Risks and open questions

- None.
