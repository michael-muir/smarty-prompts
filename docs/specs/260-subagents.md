# #260 Subagents

Issue: #260 · Milestone: Phase 8 · Requirements: P-TSK-2, FR-TSK-2, FR-AG-8

## Goal

A bot can hand part of a job to a helper: a child run with its own goal and only some of the bot's tools, under the
same approval policy. The helper's summary comes back into the chat, and Stop on the bot stops its helpers.

## Scope

- In: the `delegate {goal, tools[]}` tool, the child run, the `subagent_result` transcript entry and its chat row.
- Out: the Activity tab's list of helpers (#263 reads `subagent_result` entries). Helpers for agent CLIs (Claude,
  Codex, Cursor), which have their own subagents; `delegate` comes with the gateway tool runner (loop and Pi).
  Helpers running side by side: a model calls `delegate` like any tool, one call at a time. Nested helpers.

## Design

`server/src/tasks/subagents.ts`:

- `withSubagents(provider, req, cb, record)` runs `provider.run` with `req.subagents` set. The gateway calls it in
  place of `provider.run`, so its request and callbacks stay as they are.
- `subagents.run(goal, tools, signal)` starts a child run on the same provider and bot:
  - `prompt` is the goal; no session (a fresh conversation); the parent's workspace, sandbox, secrets, model,
    roles and accesses, so it acts on the same computer;
  - `allowedTools`: the named tools, minus `delegate`, so a helper can't start helpers. `offeredTools` keeps only
    those (every source: built-in, connectors, vault, screen, browser);
  - the parent's `requestApproval`, `requestChoice` and `requestCard`: the same approval policy and the same cards
    in the same chat;
  - its signal is `AbortSignal.any([parent signal, the tool call's signal])`: Stop on the parent stops it;
  - its text is collected, not written to the chat; its last text is the summary. Its tool status rows, sessions
    and checkpoints are not recorded on the parent's run.
- `record` is the gateway's: it appends a `subagent_result` entry (the gateway alone writes entries). The tool
  returns the same summary to the parent model.

The chat shows a `subagent_result` as a bot row headed "Helper · <goal>" with the summary as Markdown, or the
error. It uses the same classes as a message from another bot.

## Interfaces

```ts
// types.ts
EntryBody |= { kind: "subagent_result"; goal: string; tools: string[]; state: "finished" | "failed" | "interrupted";
               summary: string }
export interface SubagentAccess { run(goal: string, tools: string[], signal: AbortSignal): Promise<SubagentResult> }
RunRequest.subagents?: SubagentAccess
RunRequest.allowedTools?: string[]   // the only tools a run is offered, when set
```

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| delegate starts a child run with restricted tools | `subagents.test.ts` › the child is offered only the named tools, never delegate |
| Same approval policy | `subagents.test.ts` › a child's write asks on the parent's card |
| Summary returns as a transcript entry | `subagents.test.ts` › gateway: a `subagent_result` entry with the summary; the tool returns it |
| Stop on the parent stops children | `subagents.test.ts` › stopping the parent aborts the child; the entry says interrupted |

## Risks and open questions

- A helper's token use isn't added to the parent run's usage yet (its provider events aren't recorded).
