# SmartyPrompts on macOS

What works on macOS, what's different, and what has been checked where (#117).

## Install and updates

The app is built for Apple Silicon (arm64), as a `.dmg` and a `.zip`. It isn't signed or notarized yet (#119), so
the first time you open it macOS says it can't check it: Control-click the app, choose **Open**, then **Open** again.
After that it opens normally.

Updates: an unsigned app can't replace itself on macOS, so when a new version is out the app shows a notice; click
it to download the new one from GitHub (#46).

## The window

The window has no title bar, as most Mac apps today: the red, yellow and green buttons sit at the top of the sidebar,
and the bots start just below them. Drag the window by the top of the sidebar or the chat header; double-click
there to zoom it. Closing the window leaves the app running in the Dock, as Mac apps do; click the Dock icon to open
it again, and quit with ⌘Q.

Keyboard shortcuts use ⌘ where Windows and Linux use Ctrl. The shortcut sheet (⌘/) shows the Mac keys.

## Your computer and macOS's own prompts

When you allow a bot to work with files on your Mac (#30, #31), macOS asks once more, the first time it touches a
protected folder: Desktop, Documents, Downloads, iCloud Drive, or a removable or network drive. The prompt names
SmartyPrompts and gives its reason ("SmartyPrompts opens files in your Documents only when you allow a bot to").
Your answer is kept in **System Settings › Privacy & Security › Files and Folders**, where you can change it.

SmartyPrompts never asks for **Screen Recording** or **Accessibility**: bots can't see your screen or control your
mouse and keyboard.

## Bots' computers on Apple Silicon

A bot's computer is a Linux container. On a Mac, any of these runs it: **Docker Desktop**, **OrbStack**, **Colima**
(all give the `docker` command) or **Podman** (`podman machine`). The image is built for your Mac's own architecture
(arm64), with the arm64 builds of Claude Code, Codex and the Cursor agent. Without any of them, bots work in a plain
folder instead.

## What's checked where

There's no Mac in this project's own testing; every macOS check runs on GitHub's macOS runners, which are Apple
Silicon but can't run containers.

| Check | Where |
| --- | --- |
| Tests, type check, lint, and a launch | `verify-macos.yml`: weekly, and on pull requests that change the platform folder, the styles or the workflows |
| Screenshots of the core screens on macOS | `verify-macos.yml`, as the `review-macos` artifact |
| The bot image built and run on arm64 Linux (what the Mac's container VM runs) | `verify-image.yml` |
| The `.dmg` and `.zip`, with the folder-access reasons in their `Info.plist` | `release.yml` |

**Not checked:** the window's own buttons and dragging on a real Mac (screenshots show the page, not the frame),
macOS's folder prompts, and a container running under Docker Desktop, OrbStack, Colima or Podman on a Mac. Reports
from Mac users are welcome.
