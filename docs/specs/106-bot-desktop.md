# #106 Bot desktop: a desktop and VNC in each bot's container

Issue: #106 (part A of #28) · Milestone: Phase 4 · Bot's computer · Requirements: BX-3 · Story: US-18

## Goal

Each bot's container runs a small Linux desktop, served over VNC, so the app can show it live (#107) and the user can
take over. Graphical programs a bot runs appear there. In the reference, the desktop is a wallpaper with a taskbar
(reference/screens/42-bot-computer.png).

## Design

### The desktop in the image (`container/box/Dockerfile`, `container/box/desktop.sh`)

**Packages** (Debian's own):

- `xvfb`: the X server, with no screen of its own;
- `openbox`: a window manager;
- `tint2`: the taskbar;
- `xterm`: a terminal on the taskbar;
- `x11vnc`: VNC from that display;
- `websockify`: VNC over a WebSocket, for the app's client;
- `dbus-x11` and `fonts-dejavu-core`, which those need.

**`desktop.sh`** is the container's command. It starts, in order:

1. `Xvfb :1`, at 1280×800×24.
2. `openbox` and `tint2`, on `DISPLAY=:1`.
3. `x11vnc` on display `:1`. It listens only inside the container (`-localhost`, port 5900), takes a password from
   `VNC_PASSWORD` (stored with `x11vnc -storepasswd` in a file only root can read), and is `-forever -shared`.
4. `websockify 6080 localhost:5900`.

It then waits. If any of them exits, the script exits, the container stops, and the next `ensure` starts it again.
`HOME` stays `/home/box`.

### The container (`computers.ts`)

- **Its layout is now 3** (it was 2 in #102), so older containers are replaced.
- **The port.** `-p 127.0.0.1::6080` publishes the WebSocket port on a free port of this computer, reachable only
  from it.
- **The password.** `-e VNC_PASSWORD` sets a random 8-character password per container (VNC passwords are at most
  8). It's generated when the container is created and read back from `inspect` (`Config.Env`) when needed, so it
  survives a gateway restart. It's never logged or shown in the transcript. Commands in the container can see it in their environment (it's the container's own). That
  gives a bot the password to its own desktop only, not a way onto this computer.
- **The display.** Every command run in the container gets `DISPLAY=:1` (`sandboxSpawn`), so graphical programs show
  on the desktop.

### The gateway

**`ContainerComputers.desktop(botId, signal)`** returns `{port, password}`. It ensures the container is created and
started, then reads the host port (`<cli> port <name> 6080`) and the password (`inspect`).

**`GET /bots/:id/computer`** reports the computer:

- **Containers:** `{kind: "container", state, desktop?}`. `state` is:
  - `"absent"`: not created yet;
  - `"asleep"`: created, not running;
  - `"awake"`: running.

  `desktop` (`{url: "ws://127.0.0.1:<port>", password}`) comes only when it's awake.
- **Folders:** `{kind: "folder"}`.

**`POST /bots/:id/computer/wake`** creates or starts the container, then returns the same as `GET`.

These are the gateway's only ways to reach the desktop. The password goes only to the app, over the gateway's own
connection (localhost, or with its token).

### Folder mode

There's no desktop, and `GET` says `{kind: "folder"}`.

### Review changes

**The start script.**

- **Bash.** It's bash, so `wait -n` stops the container as soon as any part exits; `sh` (dash) has no `wait -n` and
  would wait for all of them.
- **Restarts.** It clears Xvfb's lock from the last run: `/tmp` survives a restart. This was found by the live test
  once `wait -n` worked: a restarted container's desktop exited at once.
- **Any user.** It writes only under `/tmp`: the password file in a private temp folder, and the desktop's settings
  and caches in `XDG_CONFIG_HOME` and `XDG_CACHE_HOME` there, not the bot's workspace. So it runs as whichever user
  the container does: the host user on Docker for Linux (#100), who can't write `/run`.

**The image tag** hashes every file in the build folder (the Dockerfile and `desktop.sh`), so a changed script means
a new image.

**Reading versus waking.**

- **`GET` only reads.** It reads the state and, for a running container, its port and password (`desktopInfo`).
  It never recreates a container mid-run or starts an image build. Only waking (and a run) may.
- **A failed read** reports the state without a desktop, not an error.
- **Waking stops if the app goes away.** The request's close aborts the wait.

**The password's characters** are picked evenly (`randomInt`).

## Interfaces

```ts
ContainerComputers.desktop(botId: string, signal?: AbortSignal): Promise<{ port: number; password: string }>
ContainerComputers.status(botId: string): Promise<"absent" | "asleep" | "awake">
ContainerComputers.desktopInfo(botId: string): Promise<{ port: number; password: string } | undefined>  // read only
GET  /bots/:id/computer       → BotComputerStatus
POST /bots/:id/computer/wake  → BotComputerStatus
type BotComputerStatus =
  | { kind: "folder" }
  | { kind: "container"; state: "absent" | "asleep" | "awake"; desktop?: { url: string; password: string } }
```

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| A desktop over VNC per container, only from this computer, with a password | `container.test.ts`: create arguments (`-p 127.0.0.1::6080`, a `VNC_PASSWORD`, layout 3); `desktop()` reads the port and password; `container.live.ts`: the desktop's processes run, the port answers a WebSocket upgrade on 127.0.0.1, and VNC asks for a password |
| Graphical programs appear on it | `container.live.ts`: a command sees `DISPLAY=:1`, and `xdpyinfo` (or `xterm` started) works on it |
| The gateway wakes it and returns the address; folder mode says none | `http` tests of `GET` and `POST /wake` with a fake manager; `container.test.ts` |

## Manual check (2026-11-28)

On the owner's Podman (rootless, WSL2):

1. **A test container of the new image** ran `Xvfb`, `openbox`, `tint2`, `x11vnc` and `websockify`. `DISPLAY=:1`
   answered `xdpyinfo`, and the password file is root-only.
2. **From this computer,** a WebSocket to the published `127.0.0.1:<port>` got `RFB 003.008`. The only security type
   offered was 2, the VNC password.
3. **`container.live.ts` passes** with the desktop checks added, in about 44 s, along with all of #100's checks.

