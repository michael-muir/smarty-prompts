// The local-folder sandbox provider (#170): the bot's folder in the workspace store, with commands run in it on this
// computer, as folder mode does when there's no container runtime.
import { spawn } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { hostFolderFiles, insideWorkspace } from "./docker.ts";
import type { ExecRequest, ExecResult, ExecSink, SandboxHandle, SandboxProvider } from "./types.ts";
import type { WorkspaceStore } from "./workspaces.ts";

const DEFAULT_EXEC_TIMEOUT_MS = 10 * 60_000;
/** After a kill, how long to wait for the command's pipes to close before reporting it ended anyway. */
const KILL_GRACE_MS = 2000;

export class LocalSandboxProvider implements SandboxProvider {
  readonly id = "local";
  readonly files = hostFolderFiles;
  private readonly store: WorkspaceStore;

  constructor(store: WorkspaceStore) {
    this.store = store;
  }

  async ensure(botId: string, signal: AbortSignal): Promise<SandboxHandle> {
    signal.throwIfAborted();
    // The store's own folder: nothing to import or export (WorkspaceStore skips a sandbox that works in it).
    const workspaceDir = this.store.dirOf(botId);
    await mkdir(workspaceDir, { recursive: true });
    return { botId, provider: this.id, home: workspaceDir, workspaceDir };
  }

  async stop(_h: SandboxHandle, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
  }

  async destroy(h: SandboxHandle, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    await rm(h.workspaceDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }

  exec(h: SandboxHandle, req: ExecRequest, out: ExecSink, signal: AbortSignal): Promise<ExecResult> {
    const [cmd, ...args] = req.argv;
    if (!cmd) return Promise.reject(new Error("No command to run."));
    if (signal.aborted) return Promise.resolve({ exitCode: null, timedOut: false, aborted: true });
    let cwd: string;
    try {
      cwd = workingDir(h.workspaceDir, req.cwd);
    } catch (err) {
      return Promise.reject(err);
    }
    const child = spawn(cmd, args, {
      cwd,
      env: { ...process.env, ...req.env },
      stdio: ["ignore", "pipe", "pipe"],
      // Its own process group on POSIX, so a kill ends what it started too.
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => out.stdout(chunk));
    child.stderr.on("data", (chunk: string) => out.stderr(chunk));

    return new Promise((done) => {
      let timedOut = false;
      let aborted = false;
      let settled = false;
      let grace: ReturnType<typeof setTimeout> | undefined;
      const finish = (exitCode: number | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearTimeout(grace);
        signal.removeEventListener("abort", onAbort);
        done({ exitCode: timedOut || aborted ? null : exitCode, timedOut, aborted });
      };
      const kill = () => {
        killTree(child.pid);
        child.kill("SIGKILL");
        grace = setTimeout(() => finish(null), KILL_GRACE_MS);
      };
      const onAbort = () => {
        aborted = true;
        kill();
      };
      const timer = setTimeout(() => {
        timedOut = true;
        kill();
      }, req.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS);
      signal.addEventListener("abort", onAbort, { once: true });
      child.on("error", (err) => {
        out.stderr(`Couldn't run the command: ${err.message}\n`);
        finish(null);
      });
      child.on("close", (code) => finish(code));
    });
  }
}

/** Where a command starts: the workspace, a folder in it given as a sandbox path (absolute) or a relative one. */
function workingDir(workspaceDir: string, cwd: string | undefined): string {
  if (!cwd) return workspaceDir;
  if (!isAbsolute(cwd)) return insideWorkspace(workspaceDir, cwd);
  const rel = relative(resolve(workspaceDir), resolve(cwd));
  if (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)) return resolve(cwd);
  throw new Error(`"${cwd}" isn't a folder inside the workspace.`);
}

/** Ends a command and everything it started: its process group on POSIX, taskkill /T on Windows. */
function killTree(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    if (process.platform === "win32") {
      spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on("error", (err) =>
        console.warn(`Couldn't end command ${pid}:`, err.message),
      );
    } else process.kill(-pid, "SIGKILL");
  } catch (err) {
    // Already gone is fine; anything else is worth a line.
    if ((err as NodeJS.ErrnoException).code !== "ESRCH") console.warn(`Couldn't end command ${pid}:`, err);
  }
}
