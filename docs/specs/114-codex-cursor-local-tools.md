# #114 Codex and Cursor bots: tools for your computer

Issue: #114 · Milestone: Phase 6 · Follows #112 (the tools), #102 (Codex and Cursor in the container)

## Goal

Codex and Cursor bots get the same five tools for the user's computer that Claude and the built-in loop got in
#112 (`computer_run`, `computer_copy_to_workspace`, `computer_save_from_workspace`, `computer_list`,
`computer_open`), through the same `LocalGate`: the user's rules or an approval card decide every action.

## Scope

- In: Codex and Cursor, both on this computer and in the bot's container.
- Out: Gemini (no agent CLI yet); new tools.

## The route

The hard part is the container: the gateway binds to 127.0.0.1, and a rootless Podman container can't count on
reaching the host's loopback. Each provider gets the route that needs no network from the container.

### Codex: dynamic tools over its own pipe

Codex's app-server (0.172, experimental API) lets the client declare tools on `thread/start` (`dynamicTools`) and
sends each call back as a server request (`item/tool/call`) on the same stdio connection the gateway already holds,
whether Codex runs here or in the container (`exec -i`). Probed on 2026-11-29 with the real Codex: a call arrives
with `{tool, arguments}`, the answer `{contentItems: [{type: "inputText", text}], success}` reaches the model, and
the tools are still there after `thread/resume` in a new process. Codex shows no card of its own for them.

- `initialize` now sends `capabilities: { experimentalApi: true }`.
- Every new thread gets the five tools (`codexDynamicTools`). Codex fixes a thread's tools when it starts, so they're
  declared whether or not the computer is connected then; a call while it isn't connected returns "The user's
  computer isn't connected…". Their descriptions name no computer ("the user's own computer (when it's connected
  to SmartyPrompts)"), since the one connected later may be another; instead each run's developer instructions,
  which Codex takes on start and on resume, end with which computer is connected (name, platform, shell, home
  folder), or that none is (`localNote`).
- Threads started before this change don't have the tools; "Start fresh" gives a new thread that does.
- `dynamicToolCall` items become steps with the tool's own summary ("Listing D:/ on your computer").

No token is needed: nothing but this Codex process can send on its pipe.

### Cursor: an MCP server for the run

ACP's `session/new` and `session/load` take `mcpServers`; the Cursor CLI supports stdio, `http` and `sse` servers
(probed: it loads a stdio server from `session/new`, lists its tools and calls them). When the run has `local`, the
provider opens a route for the run (`local/mcp-route.ts`) and passes it as the `smartyprompts` server:

- **On this computer:** an HTTP endpoint on 127.0.0.1 and a random port, opened for the run and closed when it
  ends. Only a request with the run's token (`Authorization: Bearer <32 random bytes>`, compared in constant time)
  is served; a request with an `Origin` header (a web page) is refused; POST only; bodies up to 1 MB. No request
  timeout, since a call can wait on the user's card.
- **In the bot's container:** a relay. The gateway starts a small Python bridge in the container over `exec -i`
  (Python 3 is in the image); it listens on a Unix socket in a fresh `/tmp` folder only the container's user can
  open (0700, socket 0600) and passes lines between one client at a time and its stdin/stdout, the gateway's end.
  Cursor's MCP command is `python3 -c <client> <socket>`: it connects, sends the run's token (from its environment,
  given in the server's `env`), then passes lines both ways. The bridge drops a client with the wrong token, and
  stops when the gateway closes its input (the run's end, or a kill by the run's tag).

The MCP server itself (`local/mcp.ts`) is a few lines of JSON-RPC: `initialize` (agreeing a protocol version),
`ping`, `tools/list`, `tools/call`; notifications get no answer, anything else is "not supported". It holds no state.

**Cursor's own card.** Cursor asks permission for MCP tools. For our tools the provider answers "allow once" itself,
and `LocalGate` asks (or a rule allows): two cards would ask twice.

**When the call runs.** Cursor's MCP client gives up on a call after about a minute (seen in the live check: a
call waiting on the card timed out and Cursor retried). Its permission request has no such limit. So when Cursor
asks permission for one of our calls, and its update has already said the inputs, the provider runs the call then
(through `LocalGate`, card and all), and only then answers "allow once". The MCP `tools/call` that follows takes
that result (`RanAhead`) instead of running it again: the one with the same inputs, or else the oldest waiting for
that tool, so inputs Cursor writes differently the second time never run twice. The inputs come from the permission
request's own `rawInput`, or the call's earlier update. A call with no permission request first, or whose inputs
weren't known, runs when the MCP call comes.

If the run ends while the relay is still starting, the relay is closed as soon as it's up. The bridge gives a client
5 seconds to send its token, so one that connects and says nothing can't hold it. A call is ours when its `rawInput` names
`providerIdentifier: "smartyprompts"` and one of the five tools, or its permission title reads
`smartyprompts-<tool>: <tool>`; and only while this run's server is loaded. Anything else asks as before.

**Steps.** Cursor first reports an MCP call as "MCP: tool" with no input; the step starts at the next update,
which says which tool, so it shows the tool's own summary.

If the route can't be opened, the run goes on without the tools (a warning in the log).

### What "only the run" means

- HTTP: anything on this computer can reach 127.0.0.1, so the token is what keeps others out; the server exists only
  for the run.
- Relay: the socket is inside the bot's container, unreachable from the host except through the container runtime.
  Inside the container, every process is the bot's own: Cursor and the commands it runs share one user, so a bot's
  command could read Cursor's environment and use the token. That gives it nothing the bot doesn't already have:
  every action still goes through `LocalGate` as that bot.

### Cards outlive no run

Codex can end a turn while one of its dynamic tool calls still waits on the user's card (seen in the live check;
Codex itself waits on a call as long as it takes, 200 s probed). Until now a card still open when its run ended
stayed answerable, and a late "Allow" would have run the action for a run that was over. The gateway now expires
every card (approval, choice, card) still open when its run ends; the waiting call gets "The run was stopped.".

## Interfaces

```ts
// local/tools.ts
description(machine: LocalMachine | undefined): string;   // was (machine: LocalMachine)
export const LOCAL_SERVER = "smartyprompts";
export function localToolNamed(name: string): LocalToolDef | undefined;
export async function callLocalTool(def, args, local: LocalAccess | undefined, requestApproval, signal):
  Promise<{ ok: boolean; text: string }>;   // never throws; Claude's MCP tool now uses it too
export const NOT_CONNECTED: string;

// local/mcp.ts
export interface McpTools { list(): readonly McpTool[]; call(name, args): Promise<{ ok: boolean; text: string }> }
export async function mcpAnswer(message: unknown, tools: McpTools): Promise<McpAnswer | undefined>;

// local/mcp-route.ts
export type AcpMcpServer = { type: "http"; name; url; headers } | { name; command; args; env };
export interface McpRoute { server: AcpMcpServer; close(): void }
export async function httpRoute(tools: McpTools): Promise<McpRoute>;
export async function containerRoute(ref: SandboxRef, tools: McpTools, signal: AbortSignal): Promise<McpRoute>;

// providers/codex.ts
export function codexDynamicTools(machine: LocalMachine | undefined): Json[];
// providers/cursor.ts
export function ourToolCall(input: Json | undefined, title?: string): { def; args } | undefined;
```

No new dependency.

## Test plan

| Acceptance criterion (from the issue) | Shown by |
| --- | --- |
| A Codex bot runs a command on the user's computer after the user allows it | `codex: a tool call goes through the run's local access, and shows as a step`; live check |
| A Cursor bot does the same | `cursor: with the user's computer connected, its tools come as an MCP server only this run can call`; live check |
| Nothing else on the machine can call the route without the run's token | `local MCP over HTTP: only the run's token gets in, and the route ends with the run`; `local MCP relay: …` (Linux CI) |
| The same tools and LocalGate, with no card from the agent's own approval flow | the Cursor test above (`asked` is empty), `codex: a new thread gets the tools…` |

Other tests: `local MCP: initialize, tools/list and tools/call…`; `codex: without the user's computer connected, a
tool call says so`; `cursor: without the user's computer there's no MCP server, and another tool's permission
still asks`.

## Manual check

Done 2026-11-29 in the built app (isolated profile and data folder), with the real Codex (0.172.0) and Cursor CLIs
and the local helper connected, driven over CDP. Prompt: "Use your computer_run tool to run hostname on my
computer, then tell me what it printed."

| Bot | Computer | Result |
| --- | --- | --- |
| Codex | container (Podman) | LocalGate's card ("Run on Workstation: hostname") → Allow once → "hostname printed Workstation." One audit entry. |
| Cursor | container (Podman), first try | Card shown with no Cursor card first, but allowed after ~60 s: Cursor's MCP client had timed out and retried. Led to running the call at the permission request (above). |
| Cursor | container, after the fix | `whoami`, allowed after 75 s, through `session/load` (a resumed session) → "It printed: Michael". One audit entry. |
| Codex | container, resumed thread | `whoami`, allowed after 75 s → "whoami printed Michael." The tools survived the resume. |
| Codex | this computer (`BOT_COMPUTER=folder`) | `hostname` → card → Allow once → "It printed: Workstation". |
| Cursor | this computer (HTTP route) | `hostname`, allowed after 70 s → "It printed Workstation." |
| Cursor | this computer | `computer_list` → card → Deny → "That got denied on your side…"; no audit entry (nothing ran). |

After the review fixes (new thread, this computer): asked "Which shell does my computer use?" and to list the home
folder, Codex answered PowerShell from the run's note and listed 107 entries after one card; Cursor listed the same
107 after one card. In that run Codex also made a second, identical call and ended its turn while that call's card
was still open, leaving the card answerable after the run. Hence the gateway change below.

The relay's own test (`local MCP relay: …`) needs Python with Unix sockets, so it's skipped on Windows and runs on
the Linux CI; the container rows above ran the same relay in the real container.

## Risks and open questions

- Codex's dynamic tools are in its experimental API and could change; the Codex version in the image is pinned
  (0.172.0), and the host's is the user's own.
- Cursor's MCP client may give up on a call that waits long on a card; if so, the bot is told the call failed.
