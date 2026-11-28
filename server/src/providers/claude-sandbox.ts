// Claude Code inside the bot's container (#101): the SDK's spawn hook runs `claude` there instead of on the host,
// with only the environment it needs; sessions live in the workspace, and move between the workspace and the user's
// ~/.claude when a bot goes from a folder to a container or back.
import { randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, posix, sep } from "node:path";
import type { Options, SpawnedProcess } from "@anthropic-ai/claude-agent-sdk";
import { sandboxKill, sandboxSpawn } from "../container/sandbox.ts";
import type { SandboxRef } from "../types.ts";

type Spawn = NonNullable<Options["spawnClaudeCodeProcess"]>;

/** Variables Claude Code may need in the container, besides its own: proxies (any case: Windows names don't care). */
const PASSED = /^(ANTHROPIC_|CLAUDE_CODE_|CLAUDE_AGENT_|BUN_)|^(HTTPS?_PROXY|NO_PROXY|ALL_PROXY)$/i;

/**
 * The environment Claude Code gets in the container: its key and API address, the variables the SDK sets for it,
 * proxies, and its home. Nothing else of the host's (PATH, the user's profile) goes in. A CA bundle named by path
 * (NODE_EXTRA_CA_CERTS) isn't: that path is on this computer, not in the container.
 */
export function containerEnv(env: Readonly<Record<string, string | undefined>>, home: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined && PASSED.test(name)) out[name] = value;
  }
  out.HOME = home;
  return out;
}

/** The workspace path, or a path under it, as the container sees it; any other argument as it is. */
export function containerArg(arg: string, workspaceDir: string, home: string): string {
  if (arg === workspaceDir) return home;
  if (arg.startsWith(workspaceDir + sep)) return posix.join(home, ...arg.slice(workspaceDir.length + 1).split(sep));
  return arg;
}

/** How much of Claude Code's error output is kept for the log when it stops with an error. */
const STDERR_TAIL = 2000;

/** The SDK's spawn hook for a bot with a container: `claude <args>` inside it, killed there too on Stop. */
export function claudeSpawner(sandbox: SandboxRef, workspaceDir: string): Spawn {
  return (o) => {
    const tag = randomBytes(8).toString("hex");
    // The SDK's flags pass as they are; host paths in the workspace become the container's.
    const args = o.args.map((a) => containerArg(a, workspaceDir, sandbox.home));
    const child = sandboxSpawn(sandbox, ["claude", ...args], { env: containerEnv(o.env, sandbox.home), tag });
    const { stdin, stdout, stderr } = child;
    if (!stdin || !stdout) throw new Error("Couldn't start Claude Code in the bot's container.");
    // The SDK doesn't read stderr from a custom process: drained here, so a full pipe can't stall Claude Code, and
    // its last lines are logged if it stops with an error (a stopped container, a missing binary).
    let tail = "";
    stderr?.setEncoding("utf8");
    stderr?.on("data", (chunk: string) => {
      tail = (tail + chunk).slice(-STDERR_TAIL);
    });
    child.once("exit", (code) => {
      if (code !== 0 && code !== null && tail.trim()) {
        console.warn(`Claude Code in ${sandbox.container} stopped (exit ${code}): ${tail.trim()}`);
      }
    });
    type Listener = (...args: unknown[]) => void;
    const proc: SpawnedProcess = {
      stdin,
      stdout,
      get killed() {
        return child.killed;
      },
      get exitCode() {
        return child.exitCode;
      },
      get signalCode() {
        return child.signalCode;
      },
      // Ending the exec client doesn't end Claude Code in the container: everything tagged for this run goes too.
      kill(signal: NodeJS.Signals) {
        void sandboxKill(sandbox, tag);
        return child.kill(signal);
      },
      on(event: "exit" | "error", listener: (...args: never[]) => void) {
        child.on(event, listener as Listener);
      },
      once(event: "exit" | "error", listener: (...args: never[]) => void) {
        child.once(event, listener as Listener);
      },
      off(event: "exit" | "error", listener: (...args: never[]) => void) {
        child.off(event, listener as Listener);
      },
    };
    const signal = o.signal;
    if (signal) {
      const onAbort = () => proc.kill("SIGTERM");
      // Already stopped while starting: kill at once (a listener added now would never fire).
      if (signal.aborted) onAbort();
      else {
        signal.addEventListener("abort", onAbort, { once: true });
        child.once("exit", () => signal.removeEventListener("abort", onAbort));
      }
    }
    return proc;
  };
}

/** Claude Code's folder name for a working directory: every character but letters and digits becomes "-". */
export const projectDir = (cwd: string) => cwd.replace(/[^a-zA-Z0-9]/g, "-");

/**
 * Where a session's file is in a Claude home: under its working directory's folder, or, where Claude Code shortened
 * a long folder name, whichever project folder starting like it holds `<id>.jsonl`. Only names are read.
 */
function findSession(claudeHome: string, cwd: string, sessionId: string): string | undefined {
  const projects = join(claudeHome, "projects");
  const usual = join(projects, projectDir(cwd));
  if (existsSync(join(usual, `${sessionId}.jsonl`))) return usual;
  let dirs: string[];
  try {
    dirs = readdirSync(projects);
  } catch {
    return undefined;
  }
  const prefix = projectDir(cwd).slice(0, 100);
  const found = dirs.find((d) => d.startsWith(prefix) && existsSync(join(projects, d, `${sessionId}.jsonl`)));
  return found === undefined ? undefined : join(projects, found);
}

/** Copies one session (its file, and its folder if any) into another project folder, unless it's there already. */
function copySession(from: string, to: string, sessionId: string): boolean {
  if (existsSync(join(to, `${sessionId}.jsonl`))) return false;
  mkdirSync(to, { recursive: true });
  cpSync(join(from, `${sessionId}.jsonl`), join(to, `${sessionId}.jsonl`));
  if (existsSync(join(from, sessionId))) cpSync(join(from, sessionId), join(to, sessionId), { recursive: true });
  return true;
}

const valid = (sessionId: string) => /^[\w-]+$/.test(sessionId);

/**
 * A Claude bot's session from before containers lived in the user's ~/.claude, under its workspace path. Claude
 * Code in the container keeps sessions in the workspace (its home), so that one session is copied in, once. Nothing
 * else of the user's is read. Returns whether it moved one.
 */
export function moveSessionIn(
  workspaceDir: string,
  sessionId: string,
  home: string,
  claudeHome: string = join(homedir(), ".claude"),
): boolean {
  if (!valid(sessionId)) return false;
  const dest = join(workspaceDir, ".claude", "projects", projectDir(home));
  if (existsSync(join(dest, `${sessionId}.jsonl`))) return false;
  const src = findSession(claudeHome, workspaceDir, sessionId);
  return src ? copySession(src, dest, sessionId) : false;
}

/**
 * The other way: a bot back on a plain folder (no runtime any more) resumes on the host, where Claude Code looks in
 * the user's ~/.claude. A session made in its container is copied out there, once.
 */
export function moveSessionOut(
  workspaceDir: string,
  sessionId: string,
  home: string,
  claudeHome: string = join(homedir(), ".claude"),
): boolean {
  if (!valid(sessionId)) return false;
  if (findSession(claudeHome, workspaceDir, sessionId)) return false;
  const src = join(workspaceDir, ".claude", "projects", projectDir(home));
  if (!existsSync(join(src, `${sessionId}.jsonl`))) return false;
  return copySession(src, join(claudeHome, "projects", projectDir(workspaceDir)), sessionId);
}

/** Whether an absolute container path is the container's home or under it, `..` resolved. */
export function inHome(sandbox: SandboxRef, path: string): boolean {
  const p = posix.normalize(path);
  return p === sandbox.home || p.startsWith(`${sandbox.home}/`);
}

/**
 * A path Claude gave from inside the container, as the host sees it when it's in the workspace; others as given.
 * `..` is resolved first, so a path that leaves home isn't shown as a file on this computer.
 */
export function hostPath(sandbox: SandboxRef, workspaceDir: string, path: unknown): unknown {
  if (typeof path !== "string") return path;
  const p = path.startsWith("/") ? posix.normalize(path) : path;
  if (p === sandbox.home) return workspaceDir;
  if (p.startsWith(`${sandbox.home}/`)) return join(workspaceDir, ...p.slice(sandbox.home.length + 1).split("/"));
  return p;
}
