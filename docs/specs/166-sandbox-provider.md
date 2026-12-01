# #166 SandboxProvider interface and Docker/Podman provider

Issue: #166 · Milestone: Phase 7 · Every device, any backend · Requirements: FR-SB-2, FR-SB-3 · Design: TRD §2.6

## Goal

One interface for a bot's computer, whatever runs it: lifecycle, commands with streamed output, files and the
workspace, an optional desktop and page browser. The Docker/Podman computers (#100, #29, #106) become the first
provider behind it, with no change in behavior, and a reusable contract suite says what every provider must do.

## Scope

- In: `SandboxProvider` and its types in `server/src/sandbox/types.ts`; the docker provider in
  `server/src/sandbox/docker.ts`; the contract suite `server/test/contract/sandbox-contract.ts`, run offline against
  the docker provider over a scripted runtime (`server/test/sandbox-docker.test.ts`) and opt-in against a real one
  (`server/test/live/sandbox.live.ts`, "not run" without `LIVE_CONTAINERS=1` and a running runtime).
- Out:
  - Moving the interface to `packages/contracts` (TRD §2.6): done with the shared-contracts package, not here.
  - Switching the gateway, shell tool and agent CLIs from `ComputerManager`/`SandboxRef` to the provider: done when
    a second provider lands (7-11 to 7-14). Until then `main.ts` keeps wiring `ContainerComputers` directly, so
    nothing a user sees changes.
  - Moving the files of `server/src/container/`: the agent CLI providers import `container/sandbox.ts`; the files
    stay and the docker provider is built on them.
  - Desktop observe/act (7-11), the workspace store and provider switching (7-12), the page browser (7-13).

## Design

The provider is a thin layer over the existing container code, so the container tests keep testing the same code:

| Interface part | Docker provider |
| --- | --- |
| `ensure` | `ContainerComputers.ensure` (one container per bot, image build once, replace when out of date) |
| `stop` | `<cli> stop -t 2 smartyprompts-<bot>` (what sleep does); the mounted workspace stays |
| `destroy` | `ContainerComputers.remove` (container, workspace and sign-in copies) |
| `exec` | `sandboxSpawn` (`exec -i -w <home>`), tagged so abort kills the whole command inside (`sandboxKill`) |
| `files` | The workspace is a bind mount, so files are read and written in the host folder, paths kept inside it |
| `desktop.liveSession` | `ContainerComputers.desktop` (port and VNC password) |
| `pageBrowser` | not provided yet |

The one change to existing code: `ContainerCli` takes optional `args` put before every subcommand and carried into
`SandboxRef.cliArgs`, so tests can point a sandbox at a scripted CLI. With no `args` (the app) nothing changes.

## Interfaces

```ts
type SandboxProviderId = "docker" | "e2b" | "daytona" | "boat" | "local";
interface SandboxHandle { botId; provider; home /* workspace path inside */; workspaceDir /* host folder */; ref? }
interface ExecRequest { argv: readonly string[]; cwd?; env?; timeoutMs? }
interface ExecSink { stdout(chunk: string): void; stderr(chunk: string): void }
interface ExecResult { exitCode: number | null; timedOut: boolean; aborted: boolean }
interface SandboxFiles {
  list(h, path, signal): Promise<SandboxEntry[]>;   // { name, kind: "file" | "dir", size }
  read(h, path, signal): Promise<Uint8Array>;
  write(h, path, data, signal): Promise<void>;
  importWorkspace(h, fromDir, signal): Promise<void>;
  exportWorkspace(h, toDir, signal): Promise<void>;
}
interface SandboxDesktop { liveSession(h, signal): Promise<{ port: number; password: string }> }
interface SandboxPageBrowser { devtoolsUrl(h, signal): Promise<string> }
interface SandboxProvider { id; ensure(botId, signal); stop(h, signal); destroy(h, signal);
  exec(h, req, out, signal); files; desktop?; pageBrowser? }
```

Paths given to `files` are relative to the workspace, with `/` separators; one that leaves it (`..`, absolute) is
refused. Every call takes an `AbortSignal` and stops promptly when it fires.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| SandboxProvider defined (lifecycle, exec streamed, files incl. import/export, optional desktop/pageBrowser) | `sandbox/types.ts`; the contract suite exercises each part |
| Reusable contract suite | `describeSandboxContract` in `test/contract/sandbox-contract.ts` |
| Docker provider passes it offline | `sandbox-docker.test.ts` (scripted runtime) |
| Docker provider passes it on a real runtime | `live/sandbox.live.ts`, opt-in, skipped ("not run") without a runtime |
| No behavior change | `container.test.ts`, `sleep.test.ts`, `claude-sandbox.test.ts` and the rest pass unchanged |

Contract cases: ensure twice gives the same computer; exec streams stdout and stderr and reports the exit code;
abort ends a long command promptly; a timeout is reported; files round-trip, list, and refuse a path outside the
workspace; export then import into a fresh bot carries the files; stop keeps the files and ensure wakes it; destroy
removes them.

## Risks and open questions

- The provider isn't wired into the gateway yet, so a mistake in it can't reach users; the switch is its own issue.
