# #102 Bot containers: Codex and Cursor run inside the bot's container

Issue: #102 (part 3 of #27) · Milestone: Phase 4 · Bot's computer · Requirements: BX-1 · Story: US-17

## Goal

Codex and Cursor bots run their CLI inside the bot's container, as Claude does (#101). With that, no bot tool of any
provider touches the host.

## The owner's decision (2026-11-28)

**Inside the container, with the user's sign-in available there.** Settings warns that a bot could read that
sign-in. The alternatives were keeping them on the host, or turning them off with containers on.

## Design

### The CLIs in the image (`container/box/Dockerfile`)

Each is pinned and checked:

- **Codex 0.172.0,** the owner's version, from its GitHub release: `codex` and `codex-code-mode-host` (its shell
  host, see #96), the musl builds for x86_64 and aarch64. They're checked against the sha256 digests the release
  publishes and installed side by side in `/usr/local/bin`, as on the host.
- **Cursor's CLI 2026.11.19-f005e9d,** the owner's version, from `downloads.cursor.com/lab/<version>/linux/<arch>/
  agent-cli-package.tar.gz`. It's checked against the sha256 of our own download (the CDN publishes none),
  extracted to `/opt/cursor-agent`, and linked as `cursor-agent`.

The image grows by about 400 MB. It's built once (#100).

### The sign-in, safely shared (`server/src/container/signin.ts`)

Both CLIs refresh their sign-in now and then, and the refresh token may rotate: once the server issues a new one,
the old one may stop working. Cursor saves the new tokens by writing a temp file and renaming it over `auth.json`.

**Why not mount the user's file.** If we bind-mounted only the user's file, that rename would fail inside the
container *after* the server had rotated the token. The new token would be lost, and the user's own login on the
host would be left holding a dead one. Mounting the user's whole folder instead would expose far more (Cursor's is
the IDE's whole roaming profile).

**So each bot gets its own copy:**

- **The folder.** Each bot has a sign-in folder on the host, `<data>/bots/<id>/signin`, outside its workspace. It's
  mounted rw into its container as `/run/signin`, for every bot, with nothing in it unless the bot runs Codex or
  Cursor.
- **Before a run:** the user's sign-in file is copied in when the bot's copy is missing or older:
  - `~/.codex/auth.json` (or `$CODEX_HOME`) goes to `codex/auth.json`;
  - Cursor's goes to `xdg/cursor/auth.json`. On the host it's at `%APPDATA%\Cursor\auth.json` on Windows,
    `~/.cursor/auth.json` on macOS, and `$XDG_CONFIG_HOME/cursor/auth.json` on Linux.
- **After a run:** if the bot's copy changed (a refresh), its content is written back to the user's file *in
  place*, so the user's login holds the newest tokens too.
- **When copies are removed.** A run on any other provider removes the Codex and Cursor copies from that bot's
  folder, so a bot not on those providers never holds them.
- **Not visible in the workspace.** The copy isn't in the bot's workspace, so it isn't in its files listing or
  search. But anything the bot runs in its container can read `/run/signin`. That's the risk the owner accepted, and
  Settings says so.

### Codex in the container (`codex.ts`)

With a sandbox, the connection is `codex app-server` inside the container, through `sandboxSpawn` (#100), wrapped as
the same line connection:

- **Its own home.** `CODEX_HOME=/run/signin/codex`, so the user's `config.toml`, plugins, MCP servers, notify hook and
  history aren't there at all. The isolation flags (#25) still apply, and `codex mcp list` is skipped, since there's
  nothing to list.
- **Folders.** The thread's `cwd` is `/home/box`. Sessions are in `CODEX_HOME`, per bot, so resume and fork work.
- **Sandbox.** `danger-full-access`: Codex's own Linux sandbox (bubblewrap) doesn't run in an unprivileged
  container, and the container is the sandbox. The approval policy stays `untrusted`, so commands still ask.
- **Stop.** Ends everything the run started in the container, through its tag.
- **Cards.** There Codex wraps each command as `/bin/bash -lc '<cmd>'`, so cards show just `<cmd>`. As with the
  PowerShell form (#96), only that exact form is unwrapped.

### Cursor in the container (`cursor.ts`)

With a sandbox, the connection is `cursor-agent acp` inside the container:

- **Its environment.**
  - `HOME=/home/box`.
  - `XDG_CONFIG_HOME=/run/signin/xdg`, where the sign-in is.
  - `CURSOR_CONFIG_DIR=/run/signin/cursor`, with its sessions and settings, per bot.
- **The model.** It's chosen in that folder's `acp-config.json` before start (#96), written on the host side.
- **Folders.** The session `cwd` is `/home/box`.
- **Hooks.** The check for workspace hooks (#26) still runs on the host folder first.

### Settings

- **Bot computers:** "Each bot gets its own Linux container and runs its commands there."
- **On the Models page,** for a Codex or Cursor bot in container mode: "This bot's container holds a copy of your
  Codex sign-in. Anything the bot runs there could read it." (Cursor alike.)

### Folder mode

Without a runtime, Codex and Cursor run on the host as before (#25, #26, #96).

## Review changes

**The sign-in.**

- **Which side changed** is told by content, not by file times: a hash of what was last copied in. File times differ
  between the host and the container's VM, whose clock can drift after sleep. The bot's copy is never overwritten
  while it holds a refresh not yet written back.
- **Write-back only for the same account.** A copy goes back only when it's a valid sign-in for the same account as
  the user's: Codex's `account_id` and ID token `sub`, Cursor's access token `sub`. Anything a bot writes in place
  of its copy is refused and logged, and the user's file stays as it is.
- **Only after the CLI has exited,** so a half-written file is never read.
- **One run at a time, per CLI.** Codex runs in containers take turns, and so do Cursor runs, so two bots can't
  refresh the same rotating token at once. Stop ends the wait.
  - **The case that remains:** the user's own CLI refreshing during a bot's run. The bot's copy then holds a
    refresh token the server has already replaced, and that bot (not the user) is asked to sign in again on its next
    refresh.
- **No sign-in file.** The message says the CLI may keep its sign-in in the system keyring, which bots can't use.

**Planted config.**

- **Codex.** Its home in the sign-in folder is cleaned to an allowlist before each run: `auth.json`, sessions, logs,
  its state databases. A `config.toml` with MCP servers or a provider, hooks, rules or `AGENTS.md` the bot planted
  are gone before Codex reads them.
- **Cursor.** Its config folder is cleaned the same way: sessions, `acp-config.json` (ours) and its caches. Its home
  is a fresh `/run/signin/home` each run, not the workspace, so user-level hooks, `mcp.json`, plugins and an approval
  mode the bot planted don't carry over.
- **What still applies.** Project-level hooks in the workspace are still refused (#26).

**Other changes.**

- **Codex resume.** A thread Codex can't find (a bot newly in a container, or back out) starts a new one, rather than
  failing every message.
- **No sign-in folder.** Codex refuses a container without one, as Cursor does.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Codex and Cursor run inside the container | `signin-cli.test.ts`: a fake runtime records `exec … codex app-server` and `cursor-agent acp`, their environment and tag, the sign-in copied in and planted config gone; `codex.test.ts` and `cursor.test.ts` (container paths, the sandbox mode); live check |
| The sign-in works there; Settings warns | `signin.test.ts`: copied in when the user's changed, a refresh written back in place, a bot's write of another account or garbage refused, cleared for other providers, runs taking turns; `settings-pages.test.ts` (the note); live check |
| Neither can read or write the host | live check: each asked to `cat /mnt/c/Windows/win.ini` gets "No such file" |

**Live check,** in container mode on the owner's accounts: a Codex bot and a Cursor bot each reply, resume, run an
approved command (Linux, `/home/box`), and fail to read the host file. Afterwards the user's own host Codex and
Cursor still work (`codex login status`, `cursor-agent status`).

## Manual check (2026-11-28)

On the owner's Podman, through a gateway in container mode, with the owner's ChatGPT (Codex) and Cursor accounts:

1. **The image.** It rebuilt once with both CLIs, and the checksums passed.
2. **A Codex bot** was asked to run `uname -s; pwd; cat /mnt/c/Windows/win.ini; ls /run/signin`.
   - An approval card appeared for the command.
   - Output: `Linux`, `/home/box`, "No such file or directory", and `codex` (only its own copy).
   - The card showed `/bin/bash -lc '…'`, which led to the unwrapping above.
3. **A Cursor bot**, the same: an approval card, then `Linux`, `/home/box`, "No such file or directory", and
   `cursor xdg` (its config and its sign-in copy).
4. **A second message to each** ("the first word of that command?", no tools) resumed the session: "uname".
5. **Afterwards, on the host:** `codex login status` says "Logged in using ChatGPT", and `cursor-agent status` says
   "Logged in". The owner's own logins are intact.
6. **Clean up.** A start and stop of the gateway (with its model-list warm-up) left no Cursor process on the host;
   the processes were counted before and after. The test containers were removed.
   - About 18 other `cursor-agent acp` processes kept appearing on the machine, two at a time, while no gateway or app
     of ours was running. Something else starts them, possibly T3 Code's own Cursor support. They were left alone.

