# #29 Sleep and wake for bot computers

Issue: #29 · Milestone: Phase 4 · Bot's computer · Requirements: BX-4, UI-2 · Story: US-19

## Goal

A bot's computer (its container, #100) goes to sleep when it's been idle for a while, and wakes on the next message
or when its live view opens, with its state kept. The user sets how long "idle" is on a new Settings › Computer page,
as in the reference (reference/screens/23-settings-Computer.png).

## Design

### Sleeping (`server/src/container/sleep.ts`)

**Sleep is `stop`.** A stopped container keeps its whole filesystem; its workspace and sign-in folder are on the host
anyway (#100, #102). Waking is `start`, which `ensure` (#100) and `desktop` (#106) already do. That's the issue's
"snapshot or stop… restore on wake", without a separate snapshot.

**`SleepWatch`** keeps, per bot, when its computer was last used. It's told by:

- **runs:** when `ensure` is called for a run, and again when the run ends;
- **waking:** `POST /bots/:id/computer/wake`;
- **the live view:** while it's open, `POST /bots/:id/computer/touch` every 2 minutes. A computer being watched
  doesn't fall asleep under the user.

**The check.** Every minute, each running bot container (by label) that has been idle at least the chosen time is
stopped with `stop -t 2`. Never one with a run in progress (`gateway.isRunning`), whatever its last use.

- **Idle since the gateway started.** A container found running with no known use (from before a gateway restart)
  counts as used when the gateway started, so it gets the full idle time before sleeping.
- **"Never"** turns the check off.
- **Plain folders** have nothing to sleep.

### The setting

**Stored in the gateway,** which does the sleeping: `<data>/computer-settings.json`, `{"sleepAfterMinutes": 30}`.
The default is 30 minutes; `null` means never.

**Allowed values:** 15, 30, 60, 240 or never. Anything else is refused (400).

**Routes:**

- `GET /computer/settings` returns `{sleepAfterMinutes}`;
- `PUT /computer/settings` saves it, and the watch uses it at once.

### Settings › Computer (`app/src/renderer/src/settings/ComputerPage.tsx`)

**A new page,** "Computer", between General and Models & keys, with one section, "Bot's computer":

- **Bot computers:** what General showed (#100): "Containers (Podman)", or "Plain folders" and why. It moves here
  from General, which keeps only appearance and the system setting.
- **Put computers to sleep after:** "15 minutes", "30 minutes", "1 hour", "4 hours" or "Never". Description: "An
  idle computer sleeps to save memory. It wakes, with everything as it was, on the bot's next message." Shown only
  with containers.

### The live view

While open, it sends `touch` every 2 minutes (#107's view). If the computer sleeps anyway (the setting was lowered,
or the runtime stopped), the view shows "The computer is asleep." with "Wake", as it already does.

## Interfaces

```ts
class SleepWatch {
  constructor(opts: { cli: ContainerCli; isBusy(botId: string): boolean; settings: ComputerSettingsStore; now?: () => number; everyMs?: number })
  used(botId: string): void
  start(): void; stop(): void
  check(): Promise<string[]>   // the bots it put to sleep (for tests)
}
class ComputerSettingsStore { constructor(dataDir: string); get(): ComputerSettings; set(s: ComputerSettings): ComputerSettings }
type ComputerSettings = { sleepAfterMinutes: 15 | 30 | 60 | 240 | null }   // types.ts
GET /computer/settings · PUT /computer/settings · POST /bots/:id/computer/touch
```

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Idle computers sleep | `sleep.test.ts` (fake runtime and clock): a container idle past the setting is stopped; one used recently isn't; one mid-run never is; "never" stops none; one found from before a restart waits the full time |
| They wake on the next message, keeping their state | `container.live.ts`: write a file, sleep it (stop), then the next ensure starts it and the file is there (#100 already checks start after stop); manual check: a bot's computer sleeps, then a message wakes it |
| The idle timeout setting; Settings, Computer page | `computer-settings.test.ts`: saved, read back, invalid values refused; `http` test of the routes; `settings-pages.test.ts` (the labels); manual check of the page |

## Manual check (2026-11-28)

In the built app, isolated profile and data dir, in container mode on the owner's Podman:

1. **The new page.** Settings shows a "Computer" page between General and Models & keys. Its "Bot's computer"
   section has "Bot computers: Containers (Podman)" and "Put computers to sleep after: 30 minutes", as in the
   reference's layout. General no longer has the computer row.
2. **Changing it.** Choosing "1 hour" saved `{"sleepAfterMinutes":60}` to the gateway's `computer-settings.json`,
   and the page read it back.
3. **Sleeping and waking.** Sleep is a container stop, and waking is the start that a run or the live view already
   does. That a stopped computer starts again with its files is checked live in `container.live.ts` (#100), and
   from asleep through the live view (#107). The timing (idle, recent use, mid-run, never, from before a restart) is
   in `sleep.test.ts`, on a fake clock: waiting out 15 real minutes isn't practical.

