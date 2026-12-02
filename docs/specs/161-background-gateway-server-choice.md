# #161 7-5 Background gateway, "where bots run", connect to a server

Issue: #161 · Milestone: Phase 7 · Every device, any backend · Requirements: P-PLAT-2, P-PLAT-3, FR-GW-7 ·
Design: TRD §2.2 · Builds on: #159 (standalone gateway, `/api/v1`), #160 (accounts, device tokens, pairing),
#158 (`Platform`) · Reference: `reference/screens/mobile/12-choose-server.png`, `narrow/07-tablet-choose-server.png`

## Goal

The desktop app can run bots on this computer, keep them running after the window closes (routines keep firing),
or use a gateway on a server. First run asks which.

## Scope

- In:
  - **Background mode (FR-GW-7):** a setting, "Keep bots running after I close the app". On, the app starts the
    local gateway detached, with a lock file, and adopts it on the next start; the app menu gets "Quit and stop
    bots". Off (the default, today's behavior): the gateway stops with the app.
  - **Where bots run (P-PLAT-2):** a first onboarding step with three choices, as in the reference: *This computer*,
    *My server* (address, then sign in with the account's name and password), *Scan a code* (address and pairing code
    from another device; on the desktop it's typed or pasted, `smartyprompts://pair?...` links included).
  - **Connect to a server (P-PLAT-3):** the app talks to that gateway with a device token instead of starting one.
    Settings › General gets a "Where bots run" row showing the choice, with Change (the same three choices).
- Out (and where it goes):
  - A tray icon and starting at login (a later desktop issue; the lock file makes them simple).
  - The local helper (#30, acting on this computer) with a remote gateway: off in server mode for now; it needs its
    own consent design (an owner decision, noted in the PR).
  - QR scanning (mobile shell issue); HTTPS certificate handling beyond what Node's fetch does.

## Design

### Background gateway

- `server/src/gateway-lock.ts` (shared with the app): the lock file `DATA_DIR/gateway.lock`, JSON
  `{pid, port, token, startedAt, version}`, written by the gateway itself once it listens (`GATEWAY_LOCK`), mode 0600 (owner only; it
  holds the launch token, which is no more than the data folder already gives that user).
- Start: read the lock; if the pid is alive and `GET /api/v1/health` with its token answers, adopt it
  (`spawned: false`, but `owned: true` so "Quit and stop bots" can stop it). A stale lock (dead pid, wrong
  token, no answer in 3 s) is removed and a new gateway starts.
- Detached start: `spawn(..., {detached: true, stdio: ["ignore", logFd, logFd]})` with output to
  `DATA_DIR/logs/gateway.log`, then `unref()`. The gateway itself removes the lock on a clean exit
  (`server/src/main.ts`, only when the lock's pid is its own).
- A version change (the app updated) restarts the old gateway at the next app start; runs in progress are
  recorded as interrupted, as on any quit. A detached gateway is stopped over HTTP
  (`POST /api/v1/gateway/shutdown`, launch token only), since it has no IPC channel.
- Changing where bots run restarts the app with the new choice.
- Quit: background off → stop as today. On → leave it running; "Quit and stop bots" (menu) stops it, waiting
  for runs as `stop()` does today.

### Server mode

- Settings (`packages/contracts/src/settings.ts`): `gateway: {mode: "local"} | {mode: "server", url, deviceId}`
  and `keepRunning: boolean`. The device token is never in settings: Electron `safeStorage` encrypts it into
  `userData/device-token.bin`; when `safeStorage` isn't available (some Linux setups) the app says so and asks
  again each start rather than store it in the clear.
- `startGateway` takes the mode: server → a `GatewayClient` with the URL and the device token; a 401 sends the
  app back to the choice ("This device was signed out").
- Sign-in (*My server*): `POST /api/v1/auth/sign-in` with `device: {label: <computer name>, platform: "desktop"}`.
  Code (*Scan a code*): `POST /api/v1/pairing/redeem`. Both go through main (new IPC calls `connectServer`,
  `pairServer`, checked like every call), never from the renderer, so the token stays in main.
- `http://` addresses other than loopback and private LAN ranges are refused with a plain reason (FR-GW-2).

### UI

- `packages/ui/src/onboarding/ServerChoice.tsx`: the A/B/C choice card (keys A, B, C, Enter), then the form for
  B or C, with errors inline. *This computer* goes on to today's model step; B and C skip it (the server has its
  models) and finish onboarding.
- Settings › General: "Where bots run" (This computer / server address) with Change, and the background toggle
  (only for This computer).
- Desktop: `Platform` gains nothing new; the new calls are named gateway calls like the rest.

## Interfaces

- IPC calls: `connectServer(url, name, password)`, `pairServer(url, code)`, `useThisComputer()`, `setKeepRunning(on)`,
  `quitAndStopBots()`; results as today (`CallResult`).
- `gateway-lock.ts`: `readLock`, `writeLock`, `removeLock`, `isAlive(pid)`, `adoptable(lock, health)`.
- Settings: `gateway`, `keepRunning` (parsed with defaults: local, off).

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Local gateway may outlive the window (FR-GW-7) | `gateway-lock.test.ts` (write/read/stale/foreign pid); `gateway-process.test.ts`: start detached, a second start adopts it (same port, no new process), "stop bots" ends it and removes the lock; a killed gateway's stale lock is replaced |
| Onboarding asks where bots run (P-PLAT-2) | `onboarding.test.ts` (step order per choice, address checks); review scenes at desktop, 390×844 and 820×1180 beside `12-choose-server` and `narrow/07` |
| Desktop can connect to a server (P-PLAT-3) | `gateway-process.test.ts` against a real gateway with an account: sign in → device token → calls work; pairing code → works; revoked device → back to the choice; the token file is encrypted (fake `safeStorage`) |
| Manual | Windows: background on, close the window, a routine fires, reopen adopts it, "Quit and stop bots" stops it |

## Risks and open questions

- Adopting a gateway from an older app version: restarted at once (above), so a run in progress is cut off like on
  any quit.
- The local helper in server mode is left off; the owner decides later whether a server's bots may act on this
  computer.
