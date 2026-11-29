// Supervises the local executor's helper (#30): starts it with Node next to the gateway, renews its lease every few
// seconds over the IPC channel, and starts it again if it stops while the app runs. No Electron imports, so it's
// testable with plain Node.
import { type ChildProcess, spawn } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";

export interface HelperSupervisorOptions {
  /** The gateway's package directory (`server/`), where the helper's code is. */
  serverDir: string;
  gatewayUrl: string;
  token?: string;
  /** The helper's own folder: its machine id and audit log. */
  dataDir: string;
  node?: string;
  /** Script to run, relative to serverDir. */
  entry?: string;
  env?: NodeJS.ProcessEnv;
  leaseEveryMs?: number;
  /** The first wait before a restart; it doubles up to `restartMaxMs`. */
  restartMs?: number;
  restartMaxMs?: number;
  log?: (line: string) => void;
}

export interface HelperSupervisor {
  /** How many times the helper has been started. */
  readonly starts: number;
  /** Passes the user's approval of an action on to the helper (#31); false when none is running to tell. */
  approve(note: { approval: string; botId: string; action: unknown }): boolean;
  /** Stops the helper and doesn't start it again. */
  stop(): Promise<void>;
}

/** A helper that ran this long had settled: its next restart waits the shortest time again. */
const SETTLED_MS = 60_000;
const STOP_WAIT_MS = 5_000;

export function superviseHelper(opts: HelperSupervisorOptions): HelperSupervisor {
  const log = opts.log ?? ((line: string) => console.log(line));
  const leaseEveryMs = opts.leaseEveryMs ?? 5_000;
  const firstWait = opts.restartMs ?? 1_000;
  const maxWait = opts.restartMaxMs ?? 30_000;
  let wait = firstWait;
  let starts = 0;
  let stopped = false;
  let child: ChildProcess | undefined;
  let exited: Promise<void> = Promise.resolve();
  let restart: ReturnType<typeof setTimeout> | undefined;

  const start = () => {
    if (stopped) return;
    starts++;
    const began = Date.now();
    const c = spawn(opts.node ?? "node", [opts.entry ?? join("src", "local", "main.ts")], {
      cwd: opts.serverDir,
      env: {
        ...(opts.env ?? process.env),
        GATEWAY_URL: opts.gatewayUrl,
        GATEWAY_TOKEN: opts.token ?? "",
        LOCAL_DATA_DIR: opts.dataDir,
      },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      windowsHide: true,
    });
    child = c;
    let spawned = false;
    c.once("spawn", () => {
      spawned = true;
    });
    if (c.stdout) createInterface({ input: c.stdout }).on("line", (line) => log(`[helper] ${line}`));
    if (c.stderr) createInterface({ input: c.stderr }).on("line", (line) => log(`[helper] ${line}`));
    const lease = () => {
      if (c.connected)
        c.send({ type: "lease" }, (err) => err && log(`[helper] couldn't renew its lease: ${err.message}`));
    };
    lease();
    const leases = setInterval(lease, leaseEveryMs);
    exited = new Promise<void>((resolve) => {
      let done = false;
      const end = (why: string) => {
        if (done) return;
        done = true;
        clearInterval(leases);
        resolve();
        if (stopped) return;
        if (Date.now() - began >= SETTLED_MS) wait = firstWait;
        log(`[helper] ${why}; starting it again in ${wait / 1000} s`);
        restart = setTimeout(start, wait);
        wait = Math.min(wait * 2, maxWait);
      };
      c.once("close", (code, signal) => end(`stopped (${signal ?? `code ${code}`})`));
      // A running child can report errors too (a failed send or kill): only one that never started has ended.
      c.on("error", (err) => {
        if (spawned) log(`[helper] ${err.message}`);
        else end(`couldn't start: ${err.message}`);
      });
    });
  };

  start();

  return {
    get starts() {
      return starts;
    },
    approve(note) {
      const c = child;
      if (stopped || !c?.connected) return false;
      c.send(
        { type: "approved", ...note },
        (err) => err && log(`[helper] couldn't pass on an approval: ${err.message}`),
      );
      return true;
    },
    async stop() {
      stopped = true;
      clearTimeout(restart);
      const c = child;
      if (!c || c.exitCode !== null || c.signalCode !== null) return;
      // Asked first, so it stops its commands and says bye; killed if it doesn't go.
      if (c.connected)
        c.send({ type: "shutdown" }, (err) => err && log(`[helper] couldn't ask it to stop: ${err.message}`));
      const gone = await Promise.race([exited.then(() => true), delay(STOP_WAIT_MS).then(() => false)]);
      if (!gone) {
        log("[helper] didn't stop when asked; killing it");
        c.kill();
        await exited;
      }
    },
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms).unref());
}
