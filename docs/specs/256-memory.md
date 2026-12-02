# #256 8-1 Memory store, tools and context

Issue: #256 · Milestone: Phase 8 · Requirements: P-MEM-1..3, FR-MEM-1..3 · Design: TRD §7

## Goal

A bot remembers things across chats: it saves short facts with `remember`, finds them with `recall`, drops them
with `forget`, and sees the most relevant ones at the start of every run. The person can see, edit, delete, share
and turn off memory per bot through the gateway's routes (the Settings › Memory page is #262).

## Scope

- In: the store (`server/src/memory/`), the three tools (`server/src/tools/memory.ts`), the context block for the
  built-in loop and the Pi provider, the `/memory` routes, refusing secrets.
- Out: the Settings › Memory page (#262). CLI providers (Claude, Codex, Cursor) don't get the tools or the block;
  they keep their own memory. Semantic (embedding) search: keyword and recency ranking is enough for now, with no
  new dependency.

## Design

**Store** (`server/src/memory/store.ts`, `MemoryStore`): one JSONL file per bot in `DATA_DIR/memory/<bot>.jsonl`,
shared memories in `DATA_DIR/memory/shared.jsonl`, and `DATA_DIR/memory/settings.json` holding the bots whose
memory is off. Files are small, so each change rewrites the file atomically (temp file and rename). A bot id that
isn't a plain file name is hashed for its file name. Lines that don't parse are skipped and counted in a warning
that never includes their text.

**Ranking:** the query and each memory are split into lower-case words of three letters or more; the score is the
number of query words a memory contains; ties go to the newest. `recall` returns matches only; the context block
takes matches first, then the newest memories, until a budget of 2,000 characters (about 500 tokens).

**Secrets:** `remember` and edits refuse text that contains one of the bot's secret values (the same values
`redact` in `secrets.ts` replaces) or that looks like a key (`sk-…`, `ghp_…`, `AKIA…`, `xox…-`, a private key
header). Memory text never goes into logs or error messages.

**Context:** `RunRequest.memory` (a `MemoryAccess` bound to the bot and the run) is set by the gateway when the
bot's memory is on. `runInstructions(req)` in `agent/loop.ts` appends the block to the instructions; the loop and
the Pi provider both build their system prompt from it, so the block works for both.

**Tools** (`approval: "none"`: they only touch the bot's own memory, and remember refuses secrets):

| Tool | Input | Does |
| --- | --- | --- |
| `remember` | `{text, shared?}` | saves a memory for this bot, or for every bot when `shared` |
| `recall` | `{query, limit?}` | finds this bot's and shared memories |
| `forget` | `{id}` | deletes one of them |

They are offered only when the run has `memory` (memory on).

## Interfaces

```ts
// server/src/types.ts
export interface Memory {
  id: string;
  botId: string | "shared";
  text: string;
  /** The run that saved it, or "settings" for an edit by the person. */
  source?: string;
  createdAt: number;
  updatedAt: number;
}
export interface MemoryAccess {
  remember(text: string, shared: boolean): Memory;   // throws MemoryError with a friendly reason
  recall(query: string, limit: number): Memory[];
  forget(id: string): boolean;
  /** The context block for a prompt, or "" when there is nothing to add. */
  context(prompt: string): string;
}
```

Routes (also under `/api/v1`):

| Route | Body | Answer |
| --- | --- | --- |
| `GET /memory` | | `{memories: Memory[], off: string[]}` |
| `PATCH /memory/:id` | `{text?, shared?: true}` | the memory; 400 for a secret or empty text |
| `DELETE /memory/:id` | | `{ok: true}` |
| `PUT /memory/bots/:botId` | `{enabled: boolean}` | `{off: string[]}` |

A deleted bot's memories go with it.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Per-bot and shared store | `memory.test.ts`: "keeps each bot's memories apart and shares one" |
| remember, recall, forget tools | `memory.test.ts`: "the tools remember, recall and forget" |
| Relevant memories added within a budget | `memory.test.ts`: "the context block ranks and stays in its budget"; "the loop's system prompt carries the memory block" |
| Refuses secrets | `memory.test.ts`: "remember refuses secrets" |
| Routes: list, edit, delete, share, turn off | `memory.test.ts`: "the memory routes list, edit, share, delete and turn off" |

Other tests: lines that don't parse are skipped; a bot with memory off gets no tools and no block.

## Risks and open questions

- Keyword ranking misses synonyms; good enough for a few hundred memories. Embeddings can come later.
