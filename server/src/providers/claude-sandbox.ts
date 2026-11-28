// Claude Code inside the bot's container (#101): the SDK's spawn hook runs `claude` there instead of on the host,
// with only the environment it needs; sessions live in the workspace, and a session from before moves in once.

import { randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Options, SpawnedProcess } from "@anthropic-ai/claude-agent-sdk";
import { sandboxKill, sandboxSpawn } from "../container/sandbox.ts";
import type { SandboxRef } from "../types.ts";

type Spawn = NonNullable<Options["spawnClaudeCodeProcess"]>;

/**
 * The environment Claude Code gets in the container: its key and API address, the variables the SDK sets for it,
 * and its home. Nothing else of the host's (PATH, the user's profile) goes in.
 */
export function containerEnv(env: Readonly<Record<string, string | undefined>>, home: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (/^(ANTHROPIC_|CLAUDE_CODE_|CLAUDE_AGENT_|BUN_)/.test(name)) out[name] = value;
  }
  out.HOME = home;
  return out;
}

/** The SDK's spawn hook for a bot with a container: `claude <args>` inside it, killed there too on Stop. */
export function claudeSpawner(sandbox: SandboxRef, workspaceDir: string): Spawn {
  return (o) => {
    const tag = randomBytes(8).toString("hex");
    // The SDK's flags pass as they are; one naming the host workspace means the container's home.
    const args = o.args.map((a) => (a === workspaceDir ? sandbox.home : a));
    const child = sandboxSpawn(sandbox, ["claude", ...args], { env: containerEnv(o.env, sandbox.home), tag });
    const { stdin, stdout } = child;
    if (!stdin || !stdout) throw new Error("Couldn't start Claude Code in the bot's container.");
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
    o.signal?.addEventListener("abort", () => proc.kill("SIGTERM"), { once: true });
    return proc;
  };
}

/** Claude Code's folder name for a working directory: every character but letters and digits becomes "-". */
export const projectDir = (cwd: string) => cwd.replace(/[^a-zA-Z0-9]/g, "-");

/**
 * A Claude bot's session from before containers lived in the user's ~/.claude, under its workspace path. Claude
 * Code in the container keeps sessions in the workspace (its home), so that one session (its file, and its folder if
 * any) is copied in, once. Nothing else of the user's is read. Returns whether it moved one.
 */
export function moveSessionIn(
  workspaceDir: string,
  sessionId: string,
  home: string,
  claudeHome: string = join(homedir(), ".claude"),
): boolean {
  if (!/^[\w-]+$/.test(sessionId)) return false;
  const dest = join(workspaceDir, ".claude", "projects", projectDir(home));
  if (existsSync(join(dest, `${sessionId}.jsonl`))) return false;
  const src = join(claudeHome, "projects", projectDir(workspaceDir));
  if (!existsSync(join(src, `${sessionId}.jsonl`))) return false;
  mkdirSync(dest, { recursive: true });
  cpSync(join(src, `${sessionId}.jsonl`), join(dest, `${sessionId}.jsonl`));
  if (existsSync(join(src, sessionId))) cpSync(join(src, sessionId), join(dest, sessionId), { recursive: true });
  return true;
}

/** A path Claude gave from inside the container, as the host sees it when it's in the workspace; others as given. */
export function hostPath(sandbox: SandboxRef, workspaceDir: string, path: unknown): unknown {
  if (typeof path !== "string") return path;
  if (path === sandbox.home) return workspaceDir;
  if (path.startsWith(`${sandbox.home}/`)) return join(workspaceDir, ...path.slice(sandbox.home.length + 1).split("/"));
  return path;
}
