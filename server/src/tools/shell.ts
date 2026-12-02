import type { ToolSpec } from "../agent/model.ts";
import { defaultShell, launchInSandbox, runShell, type ShellInfo, truncateMiddle } from "../agent/shell.ts";
import { redact } from "../secrets.ts";
import type { RunRemote, SandboxRef } from "../types.ts";
import { optInt, type RunShape, short, str, type Tool, type ToolContext } from "./types.ts";

export const SHELL_TIMEOUT_MS = 120_000;

export const SHELL_MAX_OUTPUT = 30_000;

/** Runs the command with bash in the bot's cloud sandbox (#170), with the same output rules as on the host. */
async function runRemote(remote: RunRemote, command: string, timeoutMs: number, ctx: ToolContext) {
  let output = "";
  const clean = (text: string) => redact(text, ctx.secrets?.() ?? {});
  const collect = (chunk: string) => {
    output += chunk;
    if (output.length > SHELL_MAX_OUTPUT * 2) output = truncateMiddle(clean(output), SHELL_MAX_OUTPUT * 2);
  };
  const env = ctx.secrets?.();
  const r = await remote.exec(
    ["bash", "-lc", command],
    { timeoutMs, ...(env ? { env } : {}) },
    { stdout: collect, stderr: collect },
    ctx.signal,
  );
  output = truncateMiddle(clean(output), SHELL_MAX_OUTPUT);
  if (r.aborted) return { ok: false, output: "The command was stopped." };
  if (r.timedOut) return { ok: false, output: `Timed out after ${timeoutMs / 1000} seconds.\n${output}` };
  return { ok: r.exitCode === 0, output: `Exit code ${r.exitCode}\n${output}`.trimEnd() };
}

/** The run's sandbox, for a tool that's only called with one. */
function sandbox(ctx: ToolContext): SandboxRef {
  if (!ctx.sandbox) throw new Error("No container for this run.");
  return ctx.sandbox;
}

export function shellTool(shell: ShellInfo = defaultShell()): Tool {
  // In the bot's container the shell is bash, whatever the host runs.
  const shellName = (run: RunShape) => (run.inContainer ? "bash" : shell.name);
  const specOf = (name: string): ToolSpec => ({
    name: "shell",
    description: `Run a ${name} command in your workspace. Returns the exit code and output. Times out after ${SHELL_TIMEOUT_MS / 1000} seconds by default.`,
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string" },
        timeout_seconds: { type: "integer", minimum: 1, maximum: 600 },
      },
      required: ["command"],
    },
  });
  return {
    spec: specOf(shell.name),
    specFor: (run) => specOf(shellName(run)),
    approval: "ask",
    promptNote: `The shell tool uses ${shell.name}, so write commands in its syntax.`,
    noteFor: (run) => `The shell tool uses ${shellName(run)}, so write commands in its syntax.`,
    summarize: (input) => `Running ${short(input.command)}`,
    async run(input, ctx) {
      const command = str(input, "command");
      const seconds = optInt(input, "timeout_seconds");
      const timeoutMs = Math.min(seconds ? seconds * 1000 : SHELL_TIMEOUT_MS, 600_000);
      if (ctx.remote) return runRemote(ctx.remote, command, timeoutMs, ctx);
      const r = await runShell(
        command,
        {
          cwd: ctx.workspaceDir,
          signal: ctx.signal,
          timeoutMs,
          maxOutput: SHELL_MAX_OUTPUT,
          env: ctx.secrets?.(),
          redact: (text) => redact(text, ctx.secrets?.() ?? {}),
          ...(ctx.sandbox ? { launch: () => launchInSandbox(sandbox(ctx), command, { ...ctx.secrets?.() }) } : {}),
        },
        shell,
      );
      if (r.aborted) return { ok: false, output: "The command was stopped." };
      if (r.timedOut) return { ok: false, output: `Timed out after ${timeoutMs / 1000} seconds.\n${r.output}` };
      return { ok: r.exitCode === 0, output: `Exit code ${r.exitCode}\n${r.output}`.trimEnd() };
    },
  };
}
