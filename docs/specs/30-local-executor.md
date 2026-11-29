# #30 Local executor helper

Issue: #30 · Milestone: Phase 5 · Local executor · Requirements: LX-1, LX-3 · Story: US-20

## Goal

Bots live in sealed computers (Phase 4). This issue gives the gateway a way to act on the user's own computer when
the user allows it, as Grok Bot does (reference/BEHAVIOR.md §6). A **helper** runs on the user's machine while the
app supervises it. It pulls requests from the gateway, runs them, sends the results back, and logs each one.

**Deny by default.** Every request names the approval or standing grant that allowed it, and the helper refuses any
that doesn't. #31 adds the approval cards, the grants and the helper's own check of them. A later issue gives bots
the tools that make requests. Until then nothing in the app sends one, so no bot can reach the user's machine yet.

## Design

### Why pull

The gateway may be on another machine (`GATEWAY_URL`), and then it can't reach the user's computer. So the helper
connects out to the gateway and asks for work, as in the reference. The same design works when both are local.

### The protocol (`server/src/local/executor.ts` on the gateway, routes in `http.ts`)

All routes need the gateway's token, like every other route.

- **`POST /local/hello`** `{machineId, name, platform, shell, localRoot, capabilities}` returns `{session}`.
  - A new hello from the same machine replaces its old session.
  - One helper is online at a time; a newer machine's hello replaces the older one's session too.
- **`POST /local/poll`** `{session, ack}` waits up to 25 s and returns `{requests}`.
  - `ack` lists the requests the helper has taken. A request not acked is sent again on the next poll, so a lost
    poll answer doesn't lose it. The helper ignores an id it has already taken.
  - An unknown or replaced session gets 409, and the helper says hello again.
- **`POST /local/respond`** `{session, frames}`: output and results.
- **`PUT /local/files/:requestId`** (raw bytes) and **`GET /local/files/:requestId`**: a file's contents for an
  upload or a download. They're accepted only from the session the request went to, and only once.
- **`POST /local/bye`** `{session}`: the helper is leaving.
- **`GET /local/status`** returns `{online, machine?: {name, platform, shell}}`, for the app later (#31).

**Presence.** A session with no poll for 45 s is offline.

- Its requests in flight fail with "Your computer went offline."
- A request made while no helper is online fails at once with "Your computer isn't connected. Open SmartyPrompts
  on it to let bots use it."
- Requests aren't carried over to a new session: re-running a command that may already have run isn't safe.

### Requests and frames (`types.ts`)

Each request has an `id`, the `botId` it's for, and `authorizedBy: {approval: string} | {grant: string}`.

| Kind | Fields | What the helper does |
| --- | --- | --- |
| `exec` | `command`, `cwd?`, `timeoutMs` | Runs it in the machine's shell (PowerShell on Windows, the user's shell elsewhere, through `agent/shell.ts`), streaming output |
| `upload` | `path`, `to` | Sends a file from the user's computer to `to` in the bot's workspace |
| `download` | `from`, `path`, `sha256`, `bytes` | Fetches a file from the bot's workspace and writes it to the user's computer, checking its hash |
| `tool` | `name: "list" \| "open"`, `input` | `list`: a folder's entries (name, type, size, modified; at most 1000). `open`: opens a file, folder or URL with its default app |
| `cancel` | `target` | Stops that request (kills an `exec`'s whole process tree) |

**Paths** on the user's computer are taken as given when absolute, and otherwise from `localRoot` (the user's home
folder). Paths in the bot's workspace must stay inside it.

**Limits:**

- `exec` output: 200,000 characters, keeping the start and end.
- `timeoutMs`: at most 30 minutes; 2 minutes by default.
- Files: 100 MB.

**Frames** (helper to gateway):

- `output {text}`: sent in batches every 250 ms;
- `done {exitCode?, bytes?, result?}`;
- `error {message}`;
- `refused {reason}`.

**The gateway's side:**

```ts
run(req: NewLocalRequest, opts: { signal: AbortSignal; onOutput?(text: string): void }): Promise<LocalResult>
```

`LocalResult` is `{ ok: true, exitCode?, output?, bytes?, result? } | { ok: false, refused?: true, message }`.

- Aborting sends `cancel`.
- A run that gets no frames within its timeout plus 30 s fails.
- An upload's bytes are written to a temporary file, then renamed into the workspace.
- A download's bytes are served from the workspace file. The request carries its hash and size, and the helper
  checks both.

### The helper (`server/src/local/helper.ts`, started by `local/main.ts`)

A plain Node process, like the gateway, so it can be tested without Electron.

- **Its identity:**
  - `machineId`: a random id kept in `<data>/machine-id`;
  - `name`: the computer's host name;
  - `shell`: the shell's name;
  - `localRoot`: the home folder;
  - `capabilities`: `exec`, `upload`, `download`, `tool:list`, `tool:open`.
- **The loop:** hello, then poll, take, ack and run, without limit on how many requests run at once. Network errors
  retry with backoff (1 s doubling to 30 s).
- **The check:** a request is refused, and never run, when its `authorizedBy` is missing or malformed. #31 replaces
  this with a check of the approval or grant itself.
- **`open`** goes through one function per OS:
  - `explorer.exe` on Windows;
  - `open` on macOS;
  - `xdg-open` on Linux.

  It's started without a shell, so the path can't inject a command.

### Supervision (`app/src/main/local-helper.ts`)

The app starts the helper with Node, as it starts the gateway. It passes the gateway's address and token through
the environment, and its data folder is `<userData>/local`. There's an IPC channel between them:

- **The lease.** The app sends `{type: "lease"}` every 5 s. The helper exits when the channel closes (the app died)
  or after 15 s without a lease. Before it exits, it stops its running commands and says bye.
- **Restarts.** If the helper exits while the app runs, the app starts it again after 1 s, doubling up to 30 s, and
  logs why.
- **On quit,** the app stops it with the gateway.

### The audit log (`server/src/local/audit.ts`)

The helper appends one JSON line per event to `<data>/local-audit.jsonl`:

- `start`, with the request's id, bot, kind, what it does (the command, the paths, the tool and input) and its
  authorization;
- `end`, with the outcome (`done`, `error`, `refused`, `cancelled`), the exit code or byte count, and how long it
  took.

A refused request gets only an `end` line. At 5 MB the file rolls to `local-audit.1.jsonl`, keeping one old file.
Output isn't logged, only its size.

## Out of scope

- **Approvals and grants:** #31. That includes the check in the helper, and Settings › Permissions.
- **Bots' tools for the user's computer:** a new issue. These are MCP tools for Claude, Codex and Cursor that call
  `run()` after an approval.
- **Settings › Computer › "Your computer":** the "Execution on this computer" setting and the device list. These
  come with #31, as the helper's presence is what they show.
- **Packaging the helper with the app:** #46.

## Interfaces

```ts
// types.ts
type LocalAuthorization = { approval: string } | { grant: string };
type LocalAction =
  | { kind: "exec"; command: string; cwd?: string; timeoutMs?: number }
  | { kind: "upload"; path: string; to: string }
  | { kind: "download"; from: string; path: string }
  | { kind: "tool"; name: "list" | "open"; input: { path: string } };
type NewLocalRequest = LocalAction & { botId: string; authorizedBy: LocalAuthorization };
type LocalRequest = (NewLocalRequest | { kind: "cancel"; target: string }) & { id: string }; // plus sha256/bytes on a download
type LocalFrame = { requestId: string } & ({ type: "output"; text: string } | { type: "done"; … } | { type: "error"; message: string } | { type: "refused"; reason: string });
type LocalHello = { machineId; name; platform; shell; localRoot; capabilities: string[] };
type LocalStatus = { online: boolean; machine?: { name: string; platform: string; shell: string } };

class LocalExecutor { constructor(opts: { workspaceOf(botId): Promise<string>; now?; offlineAfterMs?; pollWaitMs? }); run(...); status(); }
class LocalHelper { constructor(opts: { gatewayUrl; token?; dataDir; fetch?; shell? }); start(); stop(): Promise<void> }
```

## Test plan

| Acceptance criterion (from the tasks) | Shown by |
| --- | --- |
| Pull protocol: poll, ack, submit responses | `local.test.ts`: a real gateway server and helper in one process. A request is delivered, acked and answered. An unacked request is sent again. A replaced session gets 409 and says hello again. With no helper, a request fails at once. A helper that stops polling goes offline and its request fails |
| Request kinds: exec (streamed), upload, download, local tool, cancel | `local.test.ts`: `exec` streams output and its exit code; `upload` and `download` move a file both ways, checking the hash, and refuse a workspace path outside it; `list` and `open` (open with a fake opener); `cancel` and abort stop a long command |
| Every request is refused without an authorization | `local.test.ts`: a request with no or a malformed `authorizedBy` is refused and nothing runs |
| Supervision lease: the helper exits when the app stops supervising it | `local-helper.test.ts` (app): the helper exits when the IPC channel closes and when leases stop; the app restarts it after a crash |
| Audit log of every request | `local.test.ts`: start and end lines for each request, a refused one too, with no output in them; rolling at the limit |
| Manual check | The built app starts the helper, `GET /local/status` shows the machine online, and quitting the app takes it offline |

## Manual check (2026-11-28)

In the built app (`npx electron .`), with an isolated profile and data folder:

1. **It connects.** Once the gateway was up, the app's log showed
   `[helper] [local] connected to http://127.0.0.1:<port>`. The helper's machine id was saved in `<userData>/local`.
2. **It stops with the app.** Closing the window logged `[helper] [local] stopping: the app asked`. Then the gateway
   stopped too, and no helper or gateway process was left.
3. **Requests end to end.** These run against a real gateway server and helper in `local.test.ts`: exec, both file
   directions, list, open, cancel and refusals. Nothing in the app makes requests yet (see Out of scope), so there's
   nothing more to click.
