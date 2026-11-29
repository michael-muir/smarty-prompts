# #112 Bot tools for your computer

Issue: #112 · Milestone: Phase 5 · Local executor · Follows #30 and #31

## Goal

Bots get tools that act on the user's own computer, through the local executor (#30) and only with the user's say-so
(#31): a standing rule, or an approval card. A bot in its sealed container can then, when the user wants, run a
command on their machine, move a file in or out, list a folder or open something.

## Design

### The tools (`server/src/local/tools.ts`)

The tools are defined once. Each has a name, a description that names the computer, a list of inputs, the action it
asks for, and how its result reads to the model.

| Tool | Inputs | Action |
| --- | --- | --- |
| `computer_run` | `command`, `cwd?`, `timeout_seconds?` (1 to 1800) | `exec` |
| `computer_copy_to_workspace` | `path`, `to` | `upload` |
| `computer_save_from_workspace` | `from`, `path` | `download` |
| `computer_list` | `path?` (the home folder by default) | `tool list` |
| `computer_open` | `path` (a file, folder or http(s) link) | `tool open` |

**Descriptions.** Each one says it acts on the user's computer, not the bot's workspace, and names that computer, its
OS, its shell and its home folder. Each also says the user's rules decide or the user is asked, and that a refusal
shouldn't be retried another way. `computer_run` adds that chained commands always need the user's approval (#31's
rule on prefixes).

**Results:**

- a command: `Exit code N` and its output;
- files: the bytes moved and where they went;
- a listing: one line per entry;
- a refusal: `Not allowed: <why>`.

### How a run reaches the computer

**`RunRequest.local`** (`LocalAccess` in `types.ts`) is set by the gateway only when the user's computer is connected
as the run starts. It holds the machine (name, platform, shell, home folder), and `act(action, {signal,
requestApproval})`, which is `LocalGate.act` (#31) bound to the bot. Providers pass their own run's
`requestApproval`, so the card appears in that bot's chat. Providers still only emit events; they never touch the
executor.

**The built-in loop** (`agent/tools.ts`):

- `localTools` are offered when the run shape has `local`. Their descriptions come from the machine.
- They're "read-only" to the loop, because the gate asks or a rule allows: a second card from the loop would ask
  twice.
- The loop now checks a called tool's availability against the whole run shape, as the offer does (it used only the
  card kinds).

**Claude** (`providers/claude-cards.ts`):

- The same five tools are added to the app's in-process MCP server when `local` is set.
- They go in `allowedTools`, so Claude Code's own permission card doesn't ask as well.
- The MCP server runs in the gateway's process, so this works whether Claude runs in a container or not.

**Codex and Cursor** run inside the container, and an MCP server for them must reach the gateway from there. That's
#114 (Phase 6), which needs a route the container can reach and a token for each run.

**Execution "off".** The tools are still offered while the computer is connected, and each use is refused with
"Running things on the user's computer is turned off in Settings". The gateway doesn't know the setting without
asking the computer, and the bot can then tell the user why.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| A bot in its container runs a command on the user's computer after the user allows it, and sees the output | `local-tools.test.ts`: the loop offers the tools with a connected computer, runs `computer_run` through the run's access (no loop card), and the model gets `Exit code 0` and the output. `gate.test.ts` (#31) covers the card, the allow and the run. Manual check: a built-in-loop bot asks to list a folder, the card appears, and Allow returns the listing |
| A refused or revoked request tells the bot why, and nothing runs | `local-tools.test.ts`: a refusal reads "Not allowed: <why>". `local.test.ts` and `gate.test.ts` (#31): refused and revoked requests run nothing |
| Offered only while the computer is connected | `local-tools.test.ts`: no tools without `local`. The gateway sets `local` only when the helper is connected |
| Claude gets the tools without a second card | `local-tools.test.ts`: the MCP server lists them as allowed, and a call goes through the access |

## Manual check (2026-11-29)

In the built app, with an isolated profile and data folder, and the helper connected:

1. **Claude, end to end.** A Claude bot was asked to list a scratch folder with `computer_list`.
   - The card appeared: "Allow SmartyPrompt to do this on Workstation?", with the folder, "Allow once", "Always let
     SmartyPrompt list …" and "Deny".
   - "Allow once" let it run. The helper's audit log got its start and end lines (`outcome: done`).
   - Claude answered: "That folder has two items: notes.txt, a 3-byte file; Projects/, a folder."
   - The status row read "Using mcp__smarty__computer_list". The local tools now label themselves ("Listing … on
     your computer"), with a test.
2. **The built-in loop on Ollama** (`qwen3.5:4b`) couldn't be checked live. Ollama sent nothing back within the
   gateway's limit while loading the model with its 262k context, so the request failed with "fetch failed"; that's
   a local setup problem, not this issue. The loop's path is covered by `local-tools.test.ts` on a scripted model.
3. **Quitting** left no app, gateway or helper process.
