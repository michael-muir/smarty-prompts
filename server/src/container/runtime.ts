// The container runtime (Docker or Podman), driven through its command line: both take the same commands. The CLI's
// `exec -i` gives a command's stdin and stdout as plain pipes, which is what the agent CLIs need (see the #100 spec).
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { childEnv } from "../child-env.ts";
import { findExecutable } from "../providers/stdio-rpc.ts";

export type RuntimeName = "docker" | "podman";

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * Runs the CLI with `args` and collects its output; never throws for a non-zero exit. `env` is added to the CLI's own
 * environment (values the command line mustn't show).
 */
export type Runner = (
  args: readonly string[],
  opts?: { timeoutMs?: number; env?: Readonly<Record<string, string>>; signal?: AbortSignal },
) => Promise<RunResult>;
/** Starts the CLI with `args` as a long-lived process (for exec); `env` is added to the CLI's own environment. */
export type Spawner = (args: readonly string[], env: Record<string, string>) => ChildProcess;

export type Detected = { ok: true; runtime: RuntimeName } | { ok: false; reason: string };

/** How long `info` may take before the runtime counts as not running. */
const INFO_TIMEOUT_MS = 10_000;

export class ContainerCli {
  readonly command: string;
  /** Arguments put before every subcommand (tests point the CLI at a script); none for a real runtime. */
  readonly args: readonly string[];
  private readonly run: Runner;
  private readonly spawnFn: Spawner;

  constructor(opts: { command?: string; args?: readonly string[]; run?: Runner; spawn?: Spawner } = {}) {
    this.command = opts.command ?? pickCommand();
    this.args = opts.args ?? [];
    this.run =
      opts.run ?? ((args, o) => runCli(this.command, [...this.args, ...args], o?.timeoutMs, o?.env, o?.signal));
    this.spawnFn = opts.spawn ?? ((args, env) => spawnCli(this.command, [...this.args, ...args], env));
  }

  /** Whether the runtime is there and running, and which one it is. */
  async detect(): Promise<Detected> {
    if (!this.command) return { ok: false, reason: "no Docker or Podman found" };
    const r = await this.run(["info", "--format", "json"], { timeoutMs: INFO_TIMEOUT_MS });
    const name = runtimeName(this.command);
    if (r.code !== 0) {
      const why = firstLine(r.stderr) || "it didn't answer";
      return { ok: false, reason: `${name === "podman" ? "Podman" : "Docker"} isn't running (${why})` };
    }
    return { ok: true, runtime: name };
  }

  /** Runs a CLI command; a failure throws with the CLI's own first line of explanation. */
  async must(args: readonly string[], timeoutMs?: number, env?: Readonly<Record<string, string>>): Promise<string> {
    const r = await this.run(args, { ...(timeoutMs === undefined ? {} : { timeoutMs }), ...(env ? { env } : {}) });
    if (r.code !== 0) throw new Error(`${args[0]} failed: ${firstLine(r.stderr) || `exit code ${r.code}`}`);
    return r.stdout;
  }

  /** Runs a CLI command and reports whether it succeeded, with its output; `signal` ends it early. */
  attempt(args: readonly string[], timeoutMs?: number, signal?: AbortSignal): Promise<RunResult> {
    return this.run(args, { ...(timeoutMs === undefined ? {} : { timeoutMs }), ...(signal ? { signal } : {}) });
  }

  spawn(args: readonly string[], env: Record<string, string> = {}): ChildProcess {
    return this.spawnFn(args, env);
  }
}

/** CONTAINER_CLI if set, else docker, else podman, on the PATH; "" when there's neither. */
function pickCommand(): string {
  const set = process.env.CONTAINER_CLI?.trim();
  if (set) return set;
  for (const name of ["docker", "podman"]) if (findExecutable(name)) return name;
  return "";
}

export function runtimeName(command: string): RuntimeName {
  return /podman(\.exe)?$/i.test(command.trim()) ? "podman" : "docker";
}

const firstLine = (text: string) =>
  text
    .split("\n")
    .map((l) => l.trim())
    .find(Boolean) ?? "";

/** The longest a one-off CLI command may take by default (a first image build takes longer and passes its own). */
const RUN_TIMEOUT_MS = 60_000;

function runCli(
  command: string,
  args: readonly string[],
  timeoutMs = RUN_TIMEOUT_MS,
  env: Readonly<Record<string, string>> = {},
  signal?: AbortSignal,
): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(
      command,
      [...args],
      {
        env: { ...childEnv(), ...env },
        windowsHide: true,
        timeout: timeoutMs,
        maxBuffer: 64 * 1024 * 1024,
        ...(signal ? { signal } : {}),
      },
      (err, stdout, stderr) => {
        const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
        resolve({ code, stdout: String(stdout), stderr: String(stderr) || (err && !stderr ? err.message : "") });
      },
    );
  });
}

function spawnCli(command: string, args: readonly string[], env: Record<string, string>): ChildProcess {
  return spawn(command, [...args], {
    env: { ...childEnv(), ...env },
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
}
