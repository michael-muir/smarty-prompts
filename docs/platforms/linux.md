# SmartyPrompts on Linux

What works on Linux, what's different from Windows and macOS, and what has been checked where (#118).

## Packages and updates

| Package | Updates |
| --- | --- |
| AppImage | Updates itself from GitHub Releases, installed when you quit (#46) |
| deb, rpm | No self-update: install the new package from the release page |

The installers aren't signed yet (#119).

## Keys and bot secrets

Provider keys and bot secrets go in the desktop keyring through the Secret Service: GNOME Keyring, or KWallet where
it provides the Secret Service API (KDE Plasma 6, or KWallet 5.97 or newer with it switched on). If the keyring is
locked, it asks you to unlock it, as other apps do.

**No keyring** (a server, WSL, or a minimal desktop): SmartyPrompts keeps them in an encrypted file in its data
folder instead (`secrets/store.json`, with its key in `secrets/store.key`; both readable only by you). The gateway
says so in its log when it starts. This keeps them out of plain text on disk and out of copies of the data folder
that leave the key file behind. It doesn't keep them from someone, or a program, that can read your files: on such
a machine, that's as far as any app can go without a keyring.

Which one is used is decided the first time the app starts, and kept (in `secret-store.txt` in the data folder),
so starting it once without the keyring at hand (over SSH, say) doesn't switch places. To choose for yourself, set
`SECRET_STORE=keychain` or `SECRET_STORE=file` before starting the app. A key saved in
one place isn't read from the other; the provider's environment variable (`OPENAI_API_KEY` and so on) works either
way.

## X11 and Wayland

The app runs on both. Electron uses Wayland on its own in a Wayland session, and X11 otherwise. To force one, start
it with `--ozone-platform=x11` or `--ozone-platform=wayland`.

- **Keyboard shortcuts** work inside the window on both. The app has no global (system-wide) shortcuts, so
  Wayland's limits on them don't apply.
- **Screen capture:** the app doesn't capture your screen. A bot's own desktop is a separate display in its
  container (#106), shown in the live view on either.
- **Window:** the standard title bar and window buttons of your desktop.

## Tray

There's no tray icon, on any system. On Linux, as on Windows, closing the window quits the app (on macOS it stays
in the Dock, as Mac apps do). Nothing depends on an AppIndicator.

## What's checked where

There's no Linux desktop in this project's own testing; every Linux check runs on GitHub's Ubuntu runners.

| Check | Where |
| --- | --- |
| Tests, type check, lint, and a launch on X11 (Xvfb) | Every pull request (`verify.yml`) |
| Keys with GNOME Keyring in a D-Bus session | `verify-linux.yml`: weekly, and on pull requests that change keys or the app's main process |
| Keys with no keyring (the encrypted file) | `verify-linux.yml` |
| A launch on Wayland (Weston, headless) | `verify-linux.yml` |
| The visual review's screenshots on Linux | `verify-linux.yml`, as the `review-linux` artifact |
| Installers (AppImage, deb, rpm) | `release.yml` |

**Not checked:** KDE and KWallet, a real (not headless) Wayland desktop, HiDPI scaling, and installing the deb and
rpm packages. Reports from Linux users are welcome.
