# #259 Tasks and to-dos

Issue: #259 · Milestone: Phase 8 · Requirements: P-TSK-1, FR-TSK-1

## Goal

Bots keep tasks and to-dos for multi-step work, with a state each; every client hears when one changes, and the
person can mark one done.

## Scope

- In: the task store per bot, the `task_add`, `task_update` and `task_done` tools, the routes to list and change
  tasks, a `task-changed` event stream for every client.
- Out: the Activity tab (#263). Subagents (#260). The tools for agent CLIs (Claude, Codex, Cursor), which come
  with the gateway tool runner (loop and Pi) first. A transcript entry per change: the run's status row already
  shows each tool call, and the Activity tab reads the index.

## Design

`server/src/tasks/store.ts`, `TaskStore(dataDir)`: `<dataDir>/tasks/<botId>.json`, written atomically. A task is
a piece of work; a to-do is a smaller step or a reminder. Both have the same states. Titles are at most 200
characters, notes 2000; a bot has at most 200 open items.

The store calls its listeners with `{botId, task}` (or `{botId, task, removed: true}`) after every change. The HTTP
layer streams them to every client on `GET /api/v1/tasks/events` as `event: task-changed`.

Tools (`server/src/tools/tasks.ts`), approval `none` (the bot's own notes; nothing acts outside the gateway),
offered when the run has `tasks` access (the gateway gives it to every run):

- `task_add {title, kind?, note?}` -> the id.
- `task_update {task, title?, note?, state?}`.
- `task_done {task}`.

`task` is the id or the exact title (any case), as the routine tools do.

## Interfaces

```ts
export const TASK_STATES = ["open", "done", "cancelled"] as const;
export const TASK_KINDS = ["task", "todo"] as const;
export interface BotTask {
  id: string; kind: TaskKind; title: string; state: TaskState; note?: string; createdAt: number; updatedAt: number;
}
export interface TaskAccess { add(...): BotTask; update(ref, change): BotTask; list(): BotTask[] }
RunRequest.tasks?: TaskAccess
```

| Route | Answer |
| --- | --- |
| `GET /bots/:id/tasks` | `BotTask[]`, open first, then newest |
| `PATCH /bots/:id/tasks/:tid {state}` | the task: the person marks it done, cancels it or opens it again; 400 for a bad state |
| `DELETE /bots/:id/tasks/:tid` | 204 |
| `GET /tasks/events` | SSE, `event: task-changed`, `data: {botId, task, removed?}` |

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Task and to-do entries with state per bot | `tasks.test.ts` › store adds, changes and lists per bot, kept on disk |
| task_add, task_update, task_done tools | `tasks.test.ts` › tools add, update and finish; bad input refused in words |
| task-changed events to every client | `tasks.test.ts` › two clients on /tasks/events both hear a change |
| Mark done from the UI | `tasks.test.ts` › routes: PATCH {state: "done"}; a bad state is 400 |

Other tests: a run carries its bot's tasks; `removeBot` clears a deleted bot's tasks; the stream needs access.

## Risks and open questions

- None for the owner.
