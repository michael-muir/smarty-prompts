// Runs one shell command for the agent: PowerShell on Windows, the user's shell elsewhere. Kills the whole process
// tree on abort or timeout, and caps the captured output. In a bot's container it runs bash there (#100).
import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { platform } from "node:os";
import { childEnv } from "../child-env.ts";
import { sandboxKill, sandboxSpawn } from "../container/sandbox.ts";
import type { SandboxRef } from "../types.ts";

export interface ShellOptions {
  cwd: string;
  signal: AbortSignal;
  timeoutMs: number;
  /** Characters of combined stdout and stderr to keep; the middle is dropped when it's longer. */
  maxOutput: number;
  /** Extra environment variables (the bot's secrets), over the gateway's own minus its secrets. */
  env?: Readonly<Record<string, string>>;
  /**
   * Cleans the output (cuts out the bot's secrets) before any of it is dropped, so no value can be split by a cut and
   * survive in halves.
   */
  redact?: (text: string) => string;
  /** Each piece of output as it arrives, uncleaned and uncut (the local executor streams it, #30). */
  onOutput?: (chunk: string) => void;
  /** Starts the command somewhere else than the host's shell (the bot's container); `cwd` and `env` are its job. */
  launch?: () => Launched;
}

export interface ShellResult {
  exitCode: number | null;
  output: string;
  timedOut: boolean;
  aborted: boolean;
}

export interface ShellInfo {
  /** Name shown to the model, so it writes commands in the right syntax. */
  name: string;
  command: string;
  args: (script: string) => string[];
}

export function defaultShell(os: NodeJS.Platform = platform()): ShellInfo {
  if (os === "win32") {
    return {
      name: "PowerShell",
      command: "powershell.exe",
      // PowerShell exits 1 for any failure and drops a native program's own exit code; pass the real one through.
      args: (script) => [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `$global:LASTEXITCODE = 0\n${script}\nif (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE } else { exit 1 } }\nexit $LASTEXITCODE`,
      ],
    };
  }
  const shell = process.env.SHELL || "/bin/sh";
  return { name: shell.split("/").pop() || "sh", command: shell, args: (script) => ["-c", script] };
}

/** Keeps the start and end of long output, which is where errors and results usually are. */
export function truncateMiddle(text: string, max: number): string {
  if (text.length <= max) return text;
  const keep = Math.floor((max - 60) / 2);
  const dropped = text.length - keep * 2;
  return `${text.slice(0, keep)}\n\n[… ${dropped} characters omitted …]\n\n${text.slice(-keep)}`;
}

/** A started command, and how to kill it with everything it started. */
export interface Launched {
  child: ChildProcess;
  killTree(): void;
}

/** Starts `script` in the host's shell, in its own process group (POSIX) so the whole tree can be killed. */
function launchOnHost(script: string, opts: ShellOptions, shell: ShellInfo): Launched {
  const windows = platform() === "win32";
  const child = spawn(shell.command, shell.args(script), {
    cwd: opts.cwd,
    env: { ...childEnv(), ...opts.env },
    detached: !windows,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  // Runs even after the shell itself has exited, because a background child can outlive it (the POSIX process group
  // stays valid while any member is alive).
  const killTree = () => {
    if (child.pid === undefined) return;
    if (windows) {
      const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
      killer.on("error", (err) => {
        console.warn("taskkill failed; killing the shell only", err);
        child.kill();
      });
    } else {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ESRCH") console.warn("couldn't kill the process group", err);
        child.kill("SIGKILL");
      }
    }
  };
  return { child, killTree };
}

/**
 * Starts `script` with bash inside the bot's container. Killing the `exec` client wouldn't stop the command in the
 * container, so it carries a tag that its children inherit, and a kill ends every process with that tag.
 */
export function launchInSandbox(sandbox: SandboxRef, script: string, env: Record<string, string> = {}): Launched {
  const tag = randomBytes(8).toString("hex");
  const child = sandboxSpawn(sandbox, ["bash", "-lc", script], { env, tag });
  child.stdin?.end(); // nothing to read: a command waiting on input gets end of file, as on the host
  return {
    child,
    killTree: () => {
      void sandboxKill(sandbox, tag);
      child.kill();
    },
  };
}

export function runShell(script: string, opts: ShellOptions, shell: ShellInfo = defaultShell()): Promise<ShellResult> {
  return new Promise((resolve) => {
    const { child, killTree } = opts.launch?.() ?? launchOnHost(script, opts, shell);

    let output = "";
    const clean = opts.redact ?? ((text: string) => text);
    // Hold at most twice the cap while running; truncateMiddle trims at the end. Cleaned first: a value still being
    // written sits at the very end, which a trim keeps, so only whole values are ever cut away.
    const collect = (chunk: string) => {
      opts.onOutput?.(chunk);
      output += chunk;
      if (output.length > opts.maxOutput * 2) output = truncateMiddle(clean(output), opts.maxOutput * 2);
    };
    // Decode as a stream, so a character split across two chunks isn't garbled.
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", collect);
    child.stderr?.on("data", collect);

    let timedOut = false;
    let aborted = false;
    let settled = false;
    let exitCode: number | null = null;
    const timers: NodeJS.Timeout[] = [];

    const finish = (code: number | null, extra = "") => {
      if (settled) return;
      settled = true;
      for (const t of timers) clearTimeout(t);
      opts.signal.removeEventListener("abort", onAbort);
      // A background process may still hold the pipes; stop listening to them.
      child.stdout?.destroy();
      child.stderr?.destroy();
      resolve({ exitCode: code, output: truncateMiddle(clean(output + extra), opts.maxOutput), timedOut, aborted });
    };

    const stop = (why: "timeout" | "abort") => {
      if (why === "timeout") timedOut = true;
      else aborted = true;
      killTree();
      // Don't wait for every pipe to close: return within a second even if something survived the kill.
      timers.push(setTimeout(() => finish(exitCode, "\n[Stopped waiting for the command's output.]"), STOP_GRACE_MS));
    };
    const onAbort = () => stop("abort");

    timers.push(setTimeout(() => stop("timeout"), opts.timeoutMs));
    if (opts.signal.aborted) onAbort();
    else opts.signal.addEventListener("abort", onAbort, { once: true });

    child.on("error", (err) => finish(null, `\n${err.message}`));
    child.on("exit", (code) => {
      exitCode = code;
      // Normally 'close' follows at once. If a background process keeps the output open, finish anyway.
      timers.push(
        setTimeout(
          () => finish(code, "\n[The command left a background process running; stopped waiting for its output.]"),
          EXIT_GRACE_MS,
        ),
      );
    });
    child.on("close", (code) => finish(code ?? exitCode));
  });
}

/** After a kill, how long to wait for the output to close before returning anyway. */
const STOP_GRACE_MS = 1000;
/** After the shell exits, how long to wait for background processes to release its output. */
const EXIT_GRACE_MS = 2000;
