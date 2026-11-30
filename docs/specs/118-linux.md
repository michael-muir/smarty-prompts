# #118 Linux platform details

Issue: #118 · Milestone: Phase 6 · Split from #46

## Goal

SmartyPrompts works on Linux desktops (GNOME, KDE; X11 and Wayland) and on machines with no desktop keyring, with
what's checked and what isn't written down. The owner has no Linux desktop (decision 2026-11-29), so every check
here runs on CI.

## Scope

- In: keys and bot secrets without a Secret Service; CI checks for the keyring, the fallback, Wayland and the visual
  review on Linux; a Linux support page.
- Out: a tray icon (the app has none on any OS: on Linux, as on Windows, closing the window quits; nothing to
  fall back from); global shortcuts (the app has none, only in-window ones, which work the same on Wayland); screen capture
  (the local executor has no screen tools). The issue's tray and capture items are answered in the support page.

## Design

### Keys and secrets without a keyring

Provider keys (`keys.ts`) and bot secrets (`secrets.ts`) live in the OS keychain through `@napi-rs/keyring`, which
on Linux is the Secret Service (GNOME Keyring; KWallet when it provides the Secret Service API). A headless machine
or a minimal desktop has none, and saving a key failed.

**The keyring library's own fallback.** Found by the no-keyring CI check: without a Secret Service,
`@napi-rs/keyring` quietly falls back to the kernel's keyutils keyring, which is in memory only, so keys saved on a
headless machine were lost at every reboot. Every keychain entry is now made through `keychainEntry`
(`server/src/keychain.ts`), which requires the Secret Service on Linux (`{ linux: { store: "secret-service" } }`):
without one it throws, the probe sees that, and the encrypted file is used.

New `server/src/secret-file.ts`:

- `SecretFile(dir)`: values by namespace and account, in `<dataDir>/secrets/store.json`, encrypted with
  AES-256-GCM under a random 32-byte key in `<dataDir>/secrets/store.key`. The folder is 0700 and both files 0600;
  writes go to a temp file and are renamed. **What it protects:** values are never in plain text on disk, in
  backups that leave out the key file, or in a stray copy of the data folder's JSON. **What it doesn't:** anyone
  who can read the user's files can read both files. That's the same as an unlocked keyring to that user's own
  programs, and the support page says so.
- `FileKeyStore` (a `KeyStore`, namespace `keys`) and `FileSecretStore` (a `SecretStore`, namespace `bot-secrets`).
- `chooseSecretBackend(env, platform, probe, remembered)`: `SECRET_STORE=keychain` or `file` decides (any other
  value is ignored, and the log says so). Otherwise the keychain, except on Linux: there the first start probes (a
  read of an entry that doesn't exist) and picks the keychain, or the file if the probe throws, and remembers the
  choice in `<dataDir>/secret-store.txt`. Later starts use what was chosen, so a start without the keyring to hand
  (over SSH, as a service, a D-Bus hiccup) can't quietly switch stores and make every saved key seem to vanish.
- A change is made on a copy and kept only once it's on disk; two processes making the store's key at once share
  the first one's; a damaged file is logged once, not on every request.

`main.ts` builds both stores from the choice. Nothing moves between backends: a key saved in one isn't read from the
other (the env var fallback for keys still works either way).

### CI on a Linux desktop (`.github/workflows/verify-linux.yml`)

Runs on pull requests that touch the stores, the platform folder or the workflow, weekly, and on demand:

- **Keyring:** GNOME Keyring in a D-Bus session, unlocked with a throwaway password; `server/scripts/keyring-check.ts`
  saves, reads and removes a key and a bot secret, and checks that the keychain was chosen.
- **No keyring:** the same script with no D-Bus session; checks the file was chosen and the values round-trip, and
  that `store.json` doesn't contain them.
- **Wayland:** Weston with its headless backend; the smoke launch with `--ozone-platform=wayland` and no `DISPLAY`,
  so X11 can't be used.
- **Visual review:** `npm run review` under Xvfb; the screenshots are uploaded as an artifact to compare with
  Windows. `app/scripts/review.mjs` now passes its arguments on to Electron (CI needs `--no-sandbox`).

KDE isn't checked: KWallet's Secret Service API needs a KDE session.

### Support page

`docs/platforms/linux.md`: packages (AppImage updates itself; deb and rpm don't, #46), keys and the fallback, X11
and Wayland (Electron picks Wayland in a Wayland session), no tray or global shortcuts, and what's checked where.

## Interfaces

```ts
// secret-file.ts
export class SecretFile { constructor(dir: string); get(ns, account); set(ns, account, value); delete(ns, account) }
export class FileKeyStore implements KeyStore { constructor(file: SecretFile) }
export class FileSecretStore implements SecretStore { constructor(file: SecretFile) }
export type SecretBackend = "keychain" | "file";
export function chooseSecretBackend(env, platform, probe: () => void): { backend: SecretBackend; why?: string };
export function probeKeychain(): void; // throws when there's no keychain
```

No new dependency (`node:crypto`).

## Test plan

| Acceptance criterion (from the issue) | Shown by |
| --- | --- |
| Keys save and load on GNOME | CI `verify-linux` keyring job |
| … on KDE | not checked (needs a KDE session); support page |
| … on a headless machine | `secret file: …` tests; CI no-keyring job |
| Works on X11 and Wayland | Linux smoke launch (Xvfb, every PR); CI Wayland job |
| Limits documented | `docs/platforms/linux.md` |

The app's text no longer says keys are "in your computer's keychain": "Keys stay on this computer, in its keychain
(or an encrypted file where there's none)".

Unit tests: the first choice is remembered; a failed save changes nothing; two first saves share one key; values
round-trip and survive a new instance; the file holds no value in plain text; permissions are
0600/0700 (not on Windows); a damaged or wrongly keyed file is an error that says so, never silently emptied; the
backend choice for each env, platform and probe outcome.

## Manual check

Run on CI (`verify-linux`, run 46329491773, ubuntu-latest), since the owner has no Linux desktop:

- **Keys with GNOME Keyring:** "chosen: keychain (the Secret Service)", then "keys and secrets: saved, read and
  removed".
- **Keys with no keyring:** "chosen: file (no Secret Service (… Failed to connect to socket /nonexistent/bus …))",
  then saved, read and removed, with the values checked absent from `store.json`. An earlier run of this check found
  the keyring library's silent fallback to the memory-only kernel keyring (see Design).
- **Wayland:** "smoke: ok 1 bots" under headless Weston, with no `DISPLAY`.
- **Visual review:** 14 screens captured on Linux (`review-linux` artifact). Chat, sidebar and composer looked at
  next to the Windows captures: same layout, type and colors.

Windows (here): `keyring-check.ts keychain` saved, read and removed a key and a secret in Credential Manager.

## Risks and open questions

- A Linux desktop whose keyring is present but locked prompts the user to unlock it; that's the keyring's own
  dialog, as before.
