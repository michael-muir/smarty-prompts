# #168 Workspace store and switching sandbox provider

Issue: #168 · Milestone: Phase 7 · Every device, any backend · Requirements: FR-SB-4, P-BOX-4 · Design: TRD §2.6 ·
Depends on: #166 (SandboxProvider, PR #180)

## Goal

The gateway owns each bot's files. `DATA_DIR/workspaces/<bot>/` is the source of truth, whatever sandbox runs the
bot, so switching provider never loses files.

## Scope

- In:
  - `server/src/sandbox/workspaces.ts`: the store, with the move from the old location.
  - Syncing on `ensure`, on `stop` and every N minutes, through `SandboxFiles.importWorkspace` and `exportWorkspace`.
  - Switching a bot's provider: stop, export, ensure on the new provider, import.
- Out:
  - The remote providers (E2B, Daytona, Boat): each has its own issue. Here, switching is shown between the docker
    provider and a fake second provider in tests.
  - A UI to pick a provider: comes with the provider settings.

## Design

**Location.** A bot's workspace moves from `DATA_DIR/bots/<bot>/computer/` to `DATA_DIR/workspaces/<bot>/`.
`LocalFolderComputers.folderOf` and the container mount point to the new path. The sign-in folder stays under
`bots/<bot>/signin`.

**Migration (owner decision, 2026-12-01).** It happens automatically on the gateway's first start after the upgrade.
For each bot that has an old `bots/<bot>/computer/` and no `workspaces/<bot>/`:

1. The old folder is copied to `workspaces/<bot>.moving/`, then renamed to `workspaces/<bot>/` (a crash mid-copy
   leaves only `.moving`, which the next start removes and copies again).
2. The copy is checked: the same relative paths, sizes and file contents (SHA-256) as the old folder.
3. Only then is the old folder renamed to `bots/<bot>/computer.moved-<date>/`. It is **not deleted**.
4. The move is confirmed once the bot has had a successful run, or the user confirms it in Settings. On
   confirmation the renamed old folder is deleted. Until then, Settings shows a note naming where it is.

A failed check leaves the old folder in place, logs the difference, and uses the old path for that bot. The next
start tries again. A bot's container made with the old mount is replaced on its next `ensure`, because its
workspace label no longer matches (as today, #100).

**Sync.**

- For a provider whose workspace *is* the host folder (docker bind mount, the local computer), import and export are
  no-ops.
- For one that keeps its own copy:
  - `ensure` imports the store into the sandbox.
  - `stop`, and a timer every `SYNC_MINUTES` (default 5) while the sandbox is awake, export only the files that
    changed back to the store.
  - An export is written to `workspaces/<bot>.incoming/` and swapped in, so a half-finished export never replaces
    good files.

**Switching.** `switchProvider(bot, to)`: stop and export on the old provider, then ensure and import on the new one,
then record the bot's provider. If any step fails, the bot stays on the old provider and the store is untouched.

## Interfaces

```ts
class WorkspaceStore {
  constructor(dataDir: string);
  dirOf(botId: string): string;                        // DATA_DIR/workspaces/<bot>
  migrate(botIds: readonly string[], signal: AbortSignal): Promise<MigrationReport>;
  confirmMove(botId: string): Promise<void>;           // deletes the renamed old folder
  pendingMoves(): { botId: string; oldDir: string }[];
}
interface MigrationReport { moved: string[]; failed: { botId: string; why: string }[] }
function switchProvider(bot, from: SandboxProvider, to: SandboxProvider, store, signal): Promise<SandboxHandle>;
```

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| The store is the source of truth | test: files written in a sandbox are in `workspaces/<bot>` after stop and after the timer |
| Import on ensure, export on stop and periodically | test with a fake copying provider: ensure imports, stop exports, timer exports only changes |
| Switching provider keeps files | test: docker (scripted runtime) to the fake provider and back, same files |
| Migration: move, old folder renamed not deleted, deleted on confirm | tests: move with check; crash mid-copy (`.moving` left) recovers; a failed check keeps the old path; confirm deletes |
| No change for a bot already moved | test: a second start does nothing |

## Risks and open questions

- Large workspaces make the first start slow: the copy runs once per bot, in the background, and that bot's first
  run waits for it.
