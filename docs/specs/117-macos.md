# #117 macOS platform details

Issue: #117 · Milestone: Phase 6 · Split from #46

## Goal

SmartyPrompts looks and behaves like a Mac app on macOS, asks for folder access in its own words when the local
executor first needs it, and runs bots' containers on Apple Silicon. The owner has no Mac (decision 2026-11-29), so
everything here is checked on GitHub's macOS and arm64 runners, and what they can't check is written down.

## Scope

- In: the window frame; macOS's folder-access prompts for the local executor; an image that builds and runs on
  arm64; the visual review on macOS; a macOS support page.
- Out: Screen Recording and Accessibility. The local executor (#30) has no screen or input tools, so macOS never
  asks for them; there's nothing to prompt for. Signing and notarization are #119.

## Design

### Window frame

`Platform` gains `titleBar: "default" | "hidden-inset"`; macOS is `"hidden-inset"`, Windows and Linux keep their
frames. On macOS the window has no title bar (`titleBarStyle: "hiddenInset"`), with the traffic-light buttons at
`trafficLightPosition { x: 22, y: 16 }`, over the sidebar rail (88 px wide).

The renderer marks the page `<html data-platform="mac">` at start (from `navigator.platform`, as the shortcuts
already do). On macOS:

- the sidebar's top row gets `--size-titlebar` (28 px) more top padding, so the working button sits below the
  traffic lights;
- the sidebar's top row and the chat header are drag regions (`app-region: drag`), so the window moves as a Mac
  window does; their buttons and the name pill stay clickable (`no-drag`). Double-clicking a drag region zooms the
  window, as macOS does.
- onboarding, which has no sidebar or header, is a drag region as a whole, its controls `no-drag`.

### Folder access prompts

On macOS, reading Desktop, Documents, Downloads, iCloud Drive or a removable volume asks the user first (TCC), on
behalf of the app: the local helper runs on the app's own binary, so the prompt names SmartyPrompts. The prompt shows
the app's reason from `Info.plist`; without one it shows none. `electron-builder.yml` `mac.extendInfo` adds
`NSDesktopFolderUsageDescription`, `NSDocumentsFolderUsageDescription`, `NSDownloadsFolderUsageDescription`,
`NSRemovableVolumesUsageDescription` and `NSNetworkVolumesUsageDescription`, each one sentence: "SmartyPrompts
opens files in your <folder> only when you allow a bot to." The app's own approval card (#31) still comes first;
macOS asks once, the first time.

### Bot containers on Apple Silicon

Two bugs would have broken the image on an arm64 Mac:

- The base image was pinned to an **amd64-only** manifest (`debian@sha256:311f…`). It's now the multi-arch index
  of the same snapshot (`debian:bookworm-20261123`, `sha256:1d04…`), so each machine gets its own architecture.
- The tool downloads chose their build from `TARGETARCH`, defaulting to amd64 when the builder doesn't set it
  (Docker's classic builder). The fallback is now the image's own architecture (`dpkg --print-architecture`).

The gateway finds a runtime through the `docker` or `podman` command, so Docker Desktop, OrbStack and Colima (all of
which provide `docker`) and Podman work alike.

### CI

- **`verify-image.yml`** (new): builds the bot image natively on `ubuntu-latest` (amd64) and `ubuntu-24.04-arm`
  (arm64), then checks inside it that the image is that architecture and that `claude`, `codex`, `cursor-agent` and
  Python's Unix sockets run. On pull requests that change `container/`, weekly, and on demand. This is the same Linux
  arm64 that Docker Desktop, OrbStack, Colima and Podman run on an Apple Silicon Mac; GitHub's macOS runners can't run
  containers themselves.
- **`verify-macos.yml`** gains the visual review: screenshots on macOS, uploaded as `review-macos`, to compare fonts
  and spacing. It also runs when the renderer's styles change.

### Support page

`docs/platforms/macos.md`: install (unsigned until #119: right-click › Open), updates (a notice, #46), the window,
folder prompts, containers on Apple Silicon, and what's checked where.

## Interfaces

```ts
// app/src/main/platform/types.ts
titleBar: "default" | "hidden-inset";
```

CSS: `--size-titlebar: 28px`; `:root[data-platform="mac"]` rules in `shell.css` and `onboarding.css`.

## Test plan

| Acceptance criterion (from the issue) | Shown by |
| --- | --- |
| Looks native on macOS | `platform.test.ts` (macOS gets the hidden-inset frame); the macOS review screenshots; not seen on a real Mac |
| The local executor's prompts appear when first needed | `release.yml` macOS build reads each reason from the packaged `Info.plist` (PlistBuddy); the prompt itself needs a Mac |
| A bot's container runs on Apple Silicon | `verify-image.yml` on arm64 |

## Manual check

Run on CI on 2026-11-30, since the owner has no Mac:

- **arm64 image** (`verify-image`, run 46332231271, `ubuntu-24.04-arm`): the build chose `target="arm64"` and the
  arm64 downloads passed their checksums; inside, "image architecture: arm64", `claude`, "codex-cli 0.172.0" and
  `cursor-agent` ran, and Python bound a Unix socket. On amd64: "image architecture: amd64", the same.
- **Info.plist** (`release`, run 46332231390, macOS package): PlistBuddy read all five reasons from the packaged
  app, e.g. "SmartyPrompts opens files in your Documents only when you allow a bot to."
- **macOS launch and review** (`verify-macos`, run 46332231335): "smoke: ok"; 14 screens captured at 1040×760
  with the hidden-inset frame. In the chat screen the first bot sits 28 px lower than on Windows and Linux (room
  for the window's buttons), with the rest the same. The first try captured at 1024×674: CI's macOS screen is
  1024×768, so the review window now allows a size larger than the screen (`enableLargerThanScreen`).
- **Here (Windows), with the Mac styles forced on:** the first bot moved from y=56 to y=84; the chat header was a
  drag region and the name pill wasn't.

## Risks and open questions

- Nobody has seen the window on a real Mac. The review's screenshots show the page, not the window's own buttons.
- A user who built the image before this change rebuilds it once (the Dockerfile changed, so its tag did).
