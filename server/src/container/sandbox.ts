// Running commands in a bot's container (#100), from the plain-data reference a run carries (types.ts SandboxRef):
// `<cli> exec -i -w <home> [-e NAME]… <container> argv…`. Values reach the command through the CLI's environment,
// never its command line, where other processes could read them.
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { childEnv } from "../child-env.ts";
import { type LineConnection, linesFrom } from "../providers/stdio-rpc.ts";
import type { SandboxRef } from "../types.ts";

/** The variable that tags a command and everything it starts, so a kill can find them all. */
const TAG_VAR = "SMARTY_RUN";

/** Runs argv inside the container, in its home (or `cwd`), with stdin, stdout and stderr as pipes. */
export function sandboxSpawn(
  ref: SandboxRef,
  argv: readonly string[],
  opts: { env?: Readonly<Record<string, string>>; tag?: string; cwd?: string } = {},
): ChildProcess {
  const env: Record<string, string> = { ...opts.env, ...(opts.tag ? { [TAG_VAR]: opts.tag } : {}) };
  const names = Object.keys(env).flatMap((k) => ["-e", k]);
  return spawn(
    ref.cli,
    [...(ref.cliArgs ?? []), "exec", "-i", "-w", opts.cwd ?? ref.home, ...names, ref.container, ...argv],
    {
      env: { ...childEnv(), ...env },
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
}

/** argv in the container as a line connection (an agent CLI's JSON-RPC), killed there too. */
export function sandboxLines(
  ref: SandboxRef,
  argv: readonly string[],
  env: Readonly<Record<string, string>>,
  name: string,
): LineConnection {
  const tag = randomBytes(8).toString("hex");
  const child = sandboxSpawn(ref, argv, { env, tag });
  return linesFrom(child, name, {
    kill: () => {
      void sandboxKill(ref, tag);
      child.kill();
    },
  });
}

/** Kills every process in the container started under `tag`, children included (they inherit the variable). */
export function sandboxKill(ref: SandboxRef, tag: string): Promise<void> {
  if (!/^[\w-]+$/.test(tag)) return Promise.reject(new Error("A tag is letters, digits and dashes."));
  const script = `for p in /proc/[0-9]*; do grep -qzx '${TAG_VAR}=${tag}' "$p/environ" 2>/dev/null && kill -KILL "\${p#/proc/}" 2>/dev/null; done; true`;
  return new Promise((resolve) => {
    execFile(
      ref.cli,
      [...(ref.cliArgs ?? []), "exec", ref.container, "sh", "-c", script],
      { env: childEnv(), windowsHide: true, timeout: 15_000 },
      (err, _out, stderr) => {
        if (err) console.warn(`couldn't stop a command in ${ref.container}: ${String(stderr).trim() || err.message}`);
        resolve();
      },
    );
  });
}
