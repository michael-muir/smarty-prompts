# #46 Release packaging and auto-update

Issue: #46 · Milestone: Phase 5 · Local executor · Gate E

## Goal

A tagged release builds installers for Windows, macOS and Linux. An installed app runs with nothing else installed,
and updates itself to the next release. v1 ships unsigned (owner's decision, 2026-11-28). Signing is #119; macOS
and Linux details are #117 and #118.

## Design

### Running from an installed app (`app/src/main/index.ts`)

**No Node to install.** Electron 45 ships Node 24.22, which strips TypeScript types natively. It runs the gateway
and the helper straight from their sources (checked: the gateway starts on `electron.exe` with
`ELECTRON_RUN_AS_NODE=1`, answers `/health`, and loads the native keychain module). When `app.isPackaged`:

| | In development | Installed |
| --- | --- | --- |
| Node | `node` on the PATH | `process.execPath`, with `ELECTRON_RUN_AS_NODE=1` |
| Server code | `<repo>/server` | `<resources>/server` (its sources and production `node_modules`) |
| Bot image files | `<repo>/container/box` | `<resources>/container/box` (`DEFAULT_IMAGE_DIR` already resolves there) |
| Gateway data | `DATA_DIR`, or `<repo>/data` | `<userData>/gateway-data`, unless `DATA_DIR` is set |

An installed app's own folder may not be writable, and it's replaced on update, so data never lives there.

**`ELECTRON_RUN_AS_NODE`** is set only for those two child processes, never for the app itself.

### Packaging (`app/electron-builder.yml`, `app/scripts/stage-server.mjs`)

- **New development dependency: `electron-builder` 26.18.0.** It's the standard tool for Electron installers on all
  three systems, and electron-updater is built to read what it publishes.
- **Staging.** `stage-server.mjs` copies `server/src`, `server/package.json` and its lock into `app/build/server`,
  runs `npm ci --omit=dev` there, and copies `container/box` to `app/build/container/box`. Each runner installs its
  own platform's native packages (the keychain module, Claude Code's binary).
- **Targets:**
  - Windows: NSIS, a per-user install that needs no administrator;
  - macOS: `.dmg` and `.zip`, arm64 (Intel Macs are #117);
  - Linux: AppImage, `.deb` and `.rpm`.
- **What's packed:**
  - `files` is `out/**` and `package.json`, in the asar.
  - `extraResources` is `build/server` → `server` and `build/container` → `container`, outside the asar, so Node can
    read the sources.
- **Publish:** GitHub Releases on this repo, as a draft the owner reviews and publishes.
- **Signing slots** exist but are empty. `CSC_LINK` and the Apple settings come with #119.

### Updates (`app/src/main/updates.ts`)

- **New dependency: `electron-updater` 6.8.11,** the updater that pairs with electron-builder's GitHub publishing.
- **Windows and AppImage:** when packaged, the app checks at start and then every 6 hours, downloads in the
  background, and installs on quit. The system notification says a new version is ready. Errors are logged and
  never shown as failures; a check that can't reach GitHub just tries again later.
- **macOS:** the macOS updater refuses unsigned apps, so until #119 the app doesn't self-update there. It checks
  the latest release and, when there's a newer one, the system notification says so and links to the release page.
- **`.deb` and `.rpm`:** no in-app update. They update through the package manager, as the issue says. Users who
  want self-updates use the AppImage.

### The release workflow (`.github/workflows/release.yml`)

On a `v*` tag, one job per system runs on its own runner (`windows-latest`, `macos-latest`, `ubuntu-latest`):

1. install;
2. `npm run verify`;
3. build the app;
4. stage the server;
5. `electron-builder --publish always` into the draft release.

The app's version comes from the tag, checked against `app/package.json`.

**The brand check on the package.** After packing, the brand check (#32) runs again with `BRAND_PACKAGED` set to
the unpacked app's resources, and also checks that no packaged file is a copy of a reference or design file.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| A tagged release produces installers for Windows and macOS and packages for Linux | The release workflow, run on a test tag (`v0.1.0-rc.1`) to a draft release; locally, `npm --prefix app run dist` builds the Windows installer and the unpacked app |
| The installed app runs with nothing else installed | Manual check: the unpacked Windows app passes `--smoke` on Electron's Node, with its data under `<userData>/gateway-data`; `packaging.test.ts`: the runtime paths for packaged and development |
| An installed build updates itself to the next release | `updates.test.ts`: when it checks, and what it does on each system. Manual check after the first two releases (`v0.1.0-rc.1`, then `rc.2`): an installed rc.1 offers rc.2 and installs it on quit (Windows) |
| No reference app assets ship | `brand.test.ts` with `BRAND_PACKAGED`, in the release workflow |
