# #100 Bot containers: runtime, per-bot container, built-in loop's tools inside

Issue: #100 (part 1 of #27) · Milestone: Phase 4 · Bot's computer · Requirements: BX-1, BX-2 · Story: US-17

## Goal

Each bot gets its own Linux container, its "computer", with its workspace as its home. The built-in loop's shell
runs inside it, so a bot's commands can't touch the host.

Parts 2 (#101: Claude) and 3 (#102: Codex and Cursor) move the other providers in.

## The owner's decisions (2026-11-28)

- **The runtime is Docker or Podman.** Tested on Podman, which is installed on the owner's machine: rootless, on
  WSL2.
- **Codex and Cursor go inside too, with a sign-in warning.** That's #102.

## Scope

- **In:**
  - Finding the runtime;
  - the bot image;
  - one container per bot, its workspace mounted as `/home/box`;
  - the built-in loop's shell inside it;
  - the plain-folder fallback when there's no runtime;
  - a line in Settings saying which is in use;
  - removing a bot's container when the bot is deleted.
- **Out:**
  - **The desktop and VNC** (#28).
  - **Sleep and wake** (#29). For now a container keeps running once started, until the gateway stops; see below.
  - **Claude, Codex and Cursor** inside (#101, #102). Until then they run as today, on the host.

## Design

### Talking to the runtime (`server/src/container/runtime.ts`)

The runtime is driven through its command line: `docker` or `podman`. They take the same commands.

- **Why not the HTTP API.** The CLI's `exec -i` gives a running command's stdin and stdout as plain pipes, which is
  what the agent CLIs in #101 and #102 need. The API's equivalent is a hijacked, multiplexed stream, which we'd have
  to implement ourselves. No new dependency either way.
- **Finding the runtime.** `CONTAINER_CLI` if set, otherwise `docker`, then `podman`, on the PATH. The Podman
  installer puts `podman.exe` on the machine PATH.
- **Checking it works.** `<cli> info --format json` (10 s timeout). If it fails (not installed, or the Podman
  machine is stopped), bots fall back to plain folders, and the reason is logged and shown in Settings.
- **Arguments.** All arguments go as an array (`execFile`, no shell). Bot ids are already limited to `[a-z0-9-]`.

### The image (`container/box/Dockerfile`)

- **Base and tools.** `debian:bookworm-slim`, pinned by digest, plus the everyday tools a bot's commands need:
  `bash`, `coreutils`, `findutils`, `grep`, `sed`, `git`, `curl`, `ca-certificates`, `python3`, `procps`, `less`,
  `nano`, `unzip`.
- **The tag.** `smartyprompts-box:<first 12 hex of the Dockerfile's sha256>`, so a changed Dockerfile builds a new
  image.
- **Building.** The image is built on first use (`<cli> build`). That takes a minute, once, and the first run waits
  for it. Later #28 adds the desktop to this image.

### One container per bot (`ContainerComputers`, `server/src/computer.ts`)

**`ensure(botId)`:**

1. The workspace folder is made as before: `<data>/bots/<id>/computer`.
2. The container `smartyprompts-<id>` is created if missing:
   - `--mount type=bind,source=<workspace>,target=/home/box`;
   - `-w /home/box`, `--hostname <id>`, `--label smartyprompts.bot=<id>`;
   - `--security-opt no-new-privileges`;
   - no `--pids-limit`: rootless Podman on WSL2 has no cgroup "pids" controller to apply it, and the container
     wouldn't start;
   - `sleep infinity`, so it stays up for `exec`.
3. It's started if it isn't running.
4. **Recreated if out of date.** If the container's image or mount differs from what we'd create now, it's
   replaced. Its files live in the mounted workspace, so nothing is lost.

**`remove(botId)`:** `<cli> rm -f smartyprompts-<id>`, then the folder, as before.

**Files persist.** They live in the mounted workspace on the host, so they survive container restarts, recreation
and image changes.

**`BotComputer` gains `sandbox?: Sandbox`:**

```ts
interface Sandbox {
  readonly shell: "bash";
  readonly home: string;   // "/home/box"
  /** Runs argv inside the bot's container: `<cli> exec -i -w /home/box [-e NAME]… <container> argv…`. */
  spawn(argv: string[], opts: { env?: Record<string, string> }): ChildProcess;
}
```

**Secrets.** They reach a command's environment as `-e NAME` with no value, with the value set in the spawned CLI's
own environment, which the runtime reads. So values never appear on a command line, where other processes could
see them.

### The built-in loop's tools

- **The shell.** With a sandbox, the shell tool runs `bash -lc <command>` inside the container through
  `sandbox.spawn`. It keeps today's timeout, output cap, redaction and Stop (the exec is killed; then the container
  ends the command when its stdin closes). Its prompt note says bash.
- **The file tools** (read, write, edit, list, search) keep working on the workspace folder from the host. That
  folder is what the container sees as `/home/box`, and they're already confined to it: paths are resolved and
  their real paths checked, so a symlink the bot makes inside the container pointing at `/etc` is refused, as
  outside the workspace.

`RunRequest.sandbox?` carries the sandbox to providers. Only the loop uses it in this part.

### Fallback and Settings

- **Choosing the mode.** `main.ts` uses `ContainerComputers` when the runtime works, and `LocalFolderComputers`
  otherwise. `BOT_COMPUTER=folder` forces folders.
- **`GET /computer`** returns `{mode: "container" | "folder", runtime?: "docker" | "podman", reason?}`.
- **Settings, General, "Bot computers"** shows one of:
  - "Containers (Podman)";
  - "Plain folders: <reason>", such as "no Docker or Podman found" or "Podman isn't running".

### Stopping

Containers keep running between runs, for speed. The gateway's shutdown stops them (`<cli> stop -t 2`), and the
next `ensure` starts them again. #29 replaces this with idle sleep.

### Review changes

- **When a container is up to date.** A container counts as up to date when its image and its folder match.
  - **The image.** It's compared without registry prefixes. Podman reports `localhost/smartyprompts-box:…`, which
    made every run recreate the container.
  - **The folder.** It's compared by the label `smartyprompts.workspace=<path>`, set when the container is created.
    Runtimes report mounts in their own form, such as Podman's `/mnt/d/…` and Docker Desktop's
    `/run/desktop/mnt/host/…`. Containers from before the label fall back to comparing the mount.
- **Replacing.** Before a create, `rm -f` always clears the name, so an unreadable inspect can't end in a name
  conflict.
- **The host user.** On Linux with rootful Docker, commands run as the host user (`--user uid:gid`), so the files
  they write stay the user's. Rootless Podman and the Windows and macOS runtimes map ownership themselves.
- **Commas.** A data folder whose path has a comma is refused with a clear message. `--mount` is comma-separated,
  and Podman can't quote a field; a test showed the path mangled.
- **Stop during setup.** `ensure(botId, signal)` ends the run's wait on Stop. The setup (a first build can take
  minutes) goes on, shared, for the next run.
- **Deleting a bot.** It works while the runtime is stopped: a warning is logged and the folder is still removed.
- **Shutdown.** Stopping the containers has its own short deadline (4 s), and the forced exit stays armed until it's
  done.
- **Folders chosen on purpose** (`chosen`) read "Bots work in a folder on this computer.", with no install hint.

## Interfaces

```ts
class ContainerCli { constructor(opts?: { command?: string; run?: Runner }); detect(): Promise<{ ok: true; runtime: "docker" | "podman" } | { ok: false; reason: string }>; ... }
class ContainerComputers implements ComputerManager { constructor(dataDir: string, cli: ContainerCli, imageDir: string) }
interface BotComputer { workspaceDir: string; sandbox?: Sandbox }
RunRequest.sandbox?: Sandbox
GET /computer → ComputerStatus
```

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Each bot gets its own container, workspace mounted as home | `container.test.ts`, on a scripted CLI: the create arguments, a container per bot, recreation when out of date |
| The shell runs inside the container; file tools confined | `container.test.ts`: the shell tool calls `sandbox.spawn` with `bash -lc`; the existing file tool tests |
| A command can't touch the host outside the workspace | `container.live.ts` (with a runtime; skipped without): `cat` of a host file fails; writing `/tmp` stays in the container; the host's data dir isn't visible |
| Files persist between runs and restarts | `container.live.ts`: write, restart the container, read back |
| Without a runtime, plain folders, and Settings says so | `container.test.ts` (detect failures); `http` `GET /computer`; manual check in Settings |

`container.live.ts` runs on demand (`npm --prefix server run test:live`). It's not part of `npm run verify`, since it
needs a runtime and the network for the first image build.

## Manual check (2026-11-28)

On Podman 5.8 (rootless, WSL2) on the owner's machine:

1. **`container.live.ts` passes.**
   - A second run keeps the same container: the same id, after the Podman image-name fix.
   - The image builds, and the bot runs Debian in `/home/box` with its own hostname.
   - A marker file on the host, next to the workspace, can't be found from inside.
   - `/tmp` writes stay in the container.
   - `notes.txt` survives a container stop and start.
   - Stop ends `sleep 300 & sleep 301` inside the container, in about 1.5 s, leaving no sleeps.
   - A second bot doesn't see the first's files.
2. **Through a gateway in container mode**, with a bot on local Ollama (`gemma4:12b`):
   - "run `uname -s; whoami; pwd`" showed an approval card, then `Linux`, `root`, `/home/box`.
   - "`cat /mnt/c/Windows/win.ini`" gave "No such file or directory": the host's drives aren't there.
   - A `persist.txt` it wrote appeared in its workspace folder on the host.
3. **In the built app,** Settings › General › Bot computers shows "Containers (Podman)". The description says Claude,
   Codex and Cursor bots still run on this computer until #101 and #102.
4. **Quitting the app normally** stopped the bot's container (`exited`) and left no app process.

**Found and changed.** `--pids-limit` stopped the container from starting under rootless Podman on WSL2, which has
no cgroup "pids" controller. It was dropped.

