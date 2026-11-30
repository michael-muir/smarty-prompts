# #134 Show update status in the app

Issue: #134 · Reported by the owner on 2026-11-30 after the rc.2 → rc.3 update gave no sign in the app

## Goal

The app itself says when an update is being downloaded and when it's ready, and lets the user check and install
one. Today, on Windows, the only sign is a notice in the notification centre that is easy to miss.

## Scope

- In:
  - a **Settings › Updates** page, as in the reference (`reference/screens/23-settings-Updates.png`);
  - an update button in the sidebar;
  - an Automatic Updates setting.
- Out: release notes in the app, and update channels (beta or stable).

## Design

### Status

`app/src/shared/updates.ts` (pure, shared by main and the renderer):

```ts
type UpdateStatus =
  | { state: "off"; why: "dev" | "package" } // a development build, or .deb/.rpm (their package manager updates them)
  | { state: "idle" }                         // not checked yet
  | { state: "checking" }
  | { state: "current"; checkedAt: number }
  | { state: "downloading"; version: string; percent: number }
  | { state: "ready"; version: string }       // downloaded; installs on quit or with Restart
  | { state: "available"; version: string; url: string } // macOS: it can't install itself (#119)
  | { state: "failed"; checkedAt: number };
```

- `updateText(status, now)` gives the page its line, for example "Downloading version 0.1.0-rc.4 (42%)",
  "Version 0.1.0-rc.4 is ready. Restart to install it." or "You're up to date (checked 5 min ago)".
- `updateButton(status)` gives its button: Check for Updates, Restart to Update, Download (macOS), or none while
  it's busy or updates are off.
- `sidebarUpdate(status)` gives the sidebar button's label when there's something to do (ready or available), and
  nothing otherwise.

### Main

- `app/src/main/update-controller.ts` holds the status and decides what happens, apart from Electron so it can be
  tested:
  - It maps electron-updater's events to statuses:
    - `checking-for-update` → checking;
    - `update-available` → downloading at 0%;
    - `download-progress` → downloading;
    - `update-downloaded` → ready;
    - `update-not-available` → current;
    - `error` → failed.
  - A manual check while one is running does nothing. Once an update is ready, it isn't checked again.
  - A failure keeps a ready update ready.
- `updates.ts` wires it to electron-updater (`createUpdates`, replacing `startUpdates`):
  - It now calls `checkForUpdates()` instead of `checkForUpdatesAndNotify()`, and shows its own notice when an
    update is ready. Clicking the notice opens Settings › Updates.
  - On macOS it fetches the latest release as before. A newer one becomes "available", and Download opens the
    release page.
  - Restart calls `quitAndInstall(true, true)`, which installs silently and reopens the app. The app's own
    `will-quit` still stops the gateway first.
- **Automatic Updates** (`AppSettings.autoUpdate`, default on):
  - While it's on, the app checks at start and every 6 hours, as now.
  - While it's off, the app checks only when the user presses Check for Updates. That check still downloads what
    it finds: the user asked for it.
  - An update that has downloaded installs on quit either way.
  - Turning the setting on starts the timer and checks at once. Turning it off stops the timer.
- IPC:
  - `updates:get` returns the status;
  - `updates:check` runs a check;
  - `updates:install` restarts to install, or opens the release page on macOS;
  - `updates:status` (main → renderer) sends each change to every window.
  - The renderer sends no data with these, so there's nothing to validate beyond the sender being the app's page.
- `settings:open` now carries the page to open ("updates" from the notice), so the menu and the notice share it.

### The app

- **Settings › Updates**, after Usage, with a download-arrow icon:
  - an **Automatic Updates** switch, "Download and install new versions in the background";
  - **Version 0.1.0-rc.3** with the status line under it, and the button on the right.
  - About in General stays, so both pages show the version.
- The **sidebar** shows an accent-coloured download icon above New bot when `sidebarUpdate` has a label, such as
  "Update ready: version 0.1.0-rc.4". It opens Settings › Updates rather than restarting at once, because a restart
  stops bots that are working.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Progress shows while downloading; the sidebar button once ready | `updates.test.ts` (the controller's events to statuses; text, button, sidebar label); review scene "settings-updates"; manual check |
| Check for Updates runs a check and shows its result | `updates.test.ts` (manual check: checking, then current or failed; a second press while checking does nothing) |
| With Automatic Updates off, no check on its own; it survives a restart | `updates.test.ts` (no check at start or on the timer while off); `settings.test.ts` (`autoUpdate` parses and defaults to on) |
| Restart installs and reopens | Manual check with a real release |

## Manual check (2026-11-30, Windows)

- **Review:** the new "settings-updates" scene is told an update to 0.2.0 has downloaded. It matches the reference's
  layout: the Automatic Updates switch, then "Version 0.1.0-rc.3" with "Version 0.2.0 is ready. Restart to install it."
  and a **Restart to Update** button. The sidebar shows the accent cloud icon above New bot.
- **Smoke launch:** `smoke: ok 2 bots`. A development build's status is "off", so nothing checks.
- **Still to check with real releases:** the downloading percentage, the ready notice opening Settings › Updates, and
  Restart installing and reopening the app. The installed rc.3 doesn't have this code, so this needs the next release
  installed first, then one after it. The owner checks it when those releases are made.

## Risks and open questions

- `quitAndInstall` starts the installer at once and quits the app only after. So Restart stops the gateway first, and
  if the installer doesn't start, the app quits after 5 s rather than carry on without its gateway.
- Turning Automatic Updates off doesn't cancel a download that's under way. Once downloaded, it installs on quit, as
  the switch's description says.
- On macOS, a release already found stays on show while it's checked again, and a failed check doesn't hide it.
