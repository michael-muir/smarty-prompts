# #170 E2B, Daytona and Boat sandbox providers (lifecycle, exec, files)

Issue: #170 · Milestone: Phase 7 · Every device, any backend · Requirements: P-BOX-2, FR-SB-3, VR-2 · Design: TRD §2.6,
§3

## Goal

A bot's computer can run in a cloud sandbox (E2B, Daytona or Boat) instead of Docker on this computer. Each provider
passes the same sandbox contract (#166) against an offline emulator of its vendor's HTTP API.

## Scope

- In:
  - `server/src/sandbox/remote.ts`: the shared part. A `RemoteBackend` (create or reconnect, stop, destroy, exec
    with streamed output, read, write, list) becomes a `SandboxProvider`. It adds the workspace paths, import and
    export, the bot-to-sandbox id map, and abort handling.
  - `server/src/sandbox/{boat,daytona,e2b}.ts`: one backend per vendor.
  - `server/test/emulators/{boat,daytona,e2b}/`: one emulator per vendor, with a fixture transcribed from the
    vendor's published reference and a drift test.
  - `server/test/sandbox-{boat,daytona,e2b}.test.ts`: each runs `describeSandboxContract` against its emulator.
  - `server/test/live/sandbox-cloud.live.ts`: opt-in live runs. Without a key they report "not run".
- Out:
  - Desktop and live view on cloud sandboxes: after #167 (PR #205) lands.
  - The provider setting in the UI, and wiring a provider choice into `main.ts`: a follow-up. This issue makes the
    providers and proves them.
  - Booting the shared desktop image on each vendor (template or snapshot): with the desktop work.

## Design

**Keys.** Each provider takes `apiKey(): string | undefined`. It is backed by the secret store under
`sandbox.<vendor>` (a keychain reference), read at call time. A key is only ever put in a request header. Errors are
built from the vendor's message with any key cut out, and nothing logs a header.

**Ids.** `DATA_DIR/sandboxes.json` maps `<provider>/<bot>` to the vendor's sandbox id. `ensure` uses the stored id
(start or resume it if stopped) or creates a sandbox. It records the id before waiting for the sandbox to be ready.
`destroy` deletes the sandbox and the entry.

**Paths.** The workspace is the vendor's home folder: `/home/user` on Boat and E2B, and the sandbox user's home on
Daytona. File paths go through the same lexical check as the docker provider (no `..`, absolute paths or
backslashes). Import walks the host folder and writes each file. Export lists the workspace recursively and
downloads each file. `SandboxHandle.workspaceDir` is `""`, because the workspace has no host folder, so the
workspace store (#168) syncs it.

**Exec.** The argv is joined into one POSIX-quoted command line, since every vendor takes a shell string or argv.

| Vendor | Run | Output | Stop |
| --- | --- | --- | --- |
| Boat | `POST /sandboxes/{id}/commands {detached: true}`, then `GET …/commands/{processId}/stream` | NDJSON frames `stdout`, `stderr`, `exit` | `DELETE …/commands/{processId}` |
| Daytona (toolbox) | `POST /process/session {sessionId}`, `POST /process/session/{s}/exec {command, runAsync: true}` | poll `GET …/command/{c}/logs` (JSON `{stdout, stderr}`), emitting what's new, until `GET …/command/{c}` has `exitCode` | `DELETE /process/session/{s}` |
| E2B (envd, Connect) | `POST /process.Process/Start` with Connect JSON envelopes | stream events `start {pid}`, `data {stdout\|stderr}` (base64), `end {exitCode}` | `POST /process.Process/SendSignal {SIGNAL_SIGKILL}` |

A timeout or abort stops the command on the vendor and returns `{exitCode: null, timedOut | aborted}`.

**Vendor endpoints used** (from each vendor's public reference, checked 2026-12-01):

- **Boat**: `https://boat.dev/api/v1`, `Authorization: Bearer boat_…`.
  - `POST /sandboxes` returns `{sandbox: {id, state}}`.
  - `POST /sandboxes/{id}/resume`, `POST /sandboxes/{id}/stop`, `DELETE /sandboxes/{id}`.
  - `GET /sandboxes/{id}` returns `{state}`.
  - Files: `GET /sandboxes/{id}/files?path=&encoding=base64` returns `{content}`. `PUT /sandboxes/{id}/files`
    takes `{path, content, encoding}`. `GET /sandboxes/{id}/files/list?path=` returns
    `{files: [{name, isDir, isSymlink, size}]}`.
- **Daytona**: `https://app.daytona.io/api`, `Authorization: Bearer <key>`.
  - `POST /sandbox` returns `{id, state, toolboxProxyUrl}`.
  - `POST /sandbox/{id}/start`, `POST /sandbox/{id}/stop`, `DELETE /sandbox/{id}`, `GET /sandbox/{id}`.
  - The toolbox is at `{toolboxProxyUrl}/{id}`: `GET /files?path=` returns `[FileInfo {name, isDir, size}]`;
    `GET /files/download?path=` returns the bytes; `POST /files/upload-v2?path=` takes multipart `file`. The
    process session routes are as in the table above.
- **E2B**: `https://api.e2b.app`, `X-API-Key`.
  - `POST /sandboxes {templateID, timeout}` returns `{sandboxID, envdAccessToken, domain}`.
  - `POST /sandboxes/{id}/pause` returns 204.
  - `POST /sandboxes/{id}/connect {timeout}` returns 200 or 201 with the same `Sandbox` shape.
  - `DELETE /sandboxes/{id}`.
  - envd is at `https://sandbox.e2b.app`, with headers `E2b-Sandbox-Id`, `E2b-Sandbox-Port: 49983` and
    `X-Access-Token`.
  - Files: `GET /files?path=` returns the bytes; `POST /files?path=` takes `application/octet-stream`.
  - `POST /filesystem.Filesystem/ListDir {path, depth}` returns
    `{entries: [{name, type: FILE_TYPE_FILE|FILE_TYPE_DIRECTORY, size}]}`.

Each emulator implements exactly these routes and shapes. It is backed by a temporary folder per sandbox, and runs
commands as real child processes so that abort and timeout are real. Base URLs are injectable, which is how the
tests point at the emulator.

**Emulator commands.** The contract's `print` and `sleep` commands are `js '<code>'` lines. Each emulator runs these
with Node, so the tests are the same on Windows and Linux. Any other command line goes to `sh -c`. Live runs use the
same POSIX commands as the docker live run.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Each provider passes the sandbox contract against its emulator | `sandbox-boat.test.ts`, `sandbox-daytona.test.ts`, `sandbox-e2b.test.ts` |
| Emulators match the vendors' shapes | a drift test per emulator replays the fixture's request and compares the response's field names and types |
| Keys never leak | test: a vendor error that echoes the key is reported with the key cut out |
| Live (opt-in) | `live/sandbox-cloud.live.ts`: the contract against the real service with `BOAT_API_KEY` / `DAYTONA_API_KEY` / `E2B_API_KEY`; "not run" without |

## Risks and open questions

- The fixtures are transcribed from the vendors' published references, not captured live. Each one says so, and
  should be replaced with a real capture when keys are available.
- E2B's `process.StartResponse` event shape (`start`, `data`, `end`) comes from envd's published protobuf. The
  REST page doesn't spell it out.
