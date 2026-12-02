// Finds the gateway the app talks to: attaches to GATEWAY_URL when set, connects to a server this device signed in
// to, adopts a background gateway left running, or starts the repo's gateway on a free port with a fresh token.
// No Electron imports, so it's testable with plain Node.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { GatewayClient } from "../../../packages/client/src/gateway-client.ts";
import { isAlive, readLock, removeLock } from "../../../server/src/gateway-lock.ts";

export interface StartGatewayOptions {
  /** The gateway's package directory (`server/`). */
  serverDir: string;
  env?: NodeJS.ProcessEnv;
  /** Script to run, relative to serverDir. */
  entry?: string;
  /** Node binary that runs the gateway. */
  node?: string;
  timeoutMs?: number;
  /** Gives up on starting (and stops the process) when it fires. */
  signal?: AbortSignal;
  log?: (line: string) => void;
  /** A gateway on a server this device signed in to (issue 161): nothing is started. */
  server?: { url: string; token: string };
  /**
   * Start a gateway that outlives the app (issue 161), or adopt the one a previous start left running. It writes
   * `lockFile` once it listens; its output goes to `logFile`.
   */
  background?: { lockFile: string; logFile: string; version: string };
}

export interface GatewayHandle {
  client: GatewayClient;
  /** Its token, for the local helper, which talks to it too (#30). */
  token: string | undefined;
  /** True when this app started the gateway (and so stops it). */
  spawned: boolean;
  /** Runs apart from the app: it keeps running after quitting unless stopped (issue 161). Adopted ones too. */
  detached: boolean;
  /** Settles when a gateway this app started has exited, for whatever reason. */
  exited: Promise<void>;
  stop(): Promise<void>;
}

/** How long the gateway gets to finish runs after being asked to stop: its own limit, plus a margin. */
const STOP_GRACE_MS = 7000;
const KILL_WAIT_MS = 3000;
const PORT_ATTEMPTS = 3;

export async function startGateway(opts: StartGatewayOptions): Promise<GatewayHandle> {
  const env = opts.env ?? process.env;
  const timeoutMs = opts.timeoutMs ?? 20_000;
  const log = opts.log ?? ((line: string) => console.log(line));

  if (env.GATEWAY_URL) {
    const client = new GatewayClient({ baseUrl: env.GATEWAY_URL, token: env.GATEWAY_TOKEN || undefined });
    await waitUntilHealthy(client, timeoutMs, opts.signal, () => undefined);
    const token = env.GATEWAY_TOKEN || undefined;
    return { client, token, spawned: false, detached: false, exited: new Promise(() => {}), stop: async () => {} };
  }

  if (opts.server) {
    const client = new GatewayClient({ baseUrl: opts.server.url, token: opts.server.token });
    await waitUntilHealthy(client, timeoutMs, opts.signal, () => undefined);
    // Not this app's gateway: there's no token for the local helper, and nothing to stop.
    return {
      client,
      token: undefined,
      spawned: false,
      detached: false,
      exited: new Promise(() => {}),
      stop: async () => {},
    };
  }

  if (opts.background) return startBackground(opts, opts.background, env, timeoutMs, log);

  // The port is free when picked but could be taken before the gateway binds it; a fresh port fixes that.
  for (let attempt = 1; ; attempt++) {
    try {
      return await spawnGateway(opts, env, timeoutMs, log);
    } catch (err) {
      if (!(err instanceof PortTakenError) || attempt >= PORT_ATTEMPTS) throw err;
      log(`[gateway] port ${err.port} was taken; trying another`);
    }
  }
}

class PortTakenError extends Error {
  readonly port: number;
  constructor(port: number) {
    super(`Port ${port} is in use`);
    this.port = port;
  }
}

async function spawnGateway(
  opts: StartGatewayOptions,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  log: (line: string) => void,
): Promise<GatewayHandle> {
  const port = await freePort();
  const token = randomBytes(32).toString("hex");
  const child = spawn(opts.node ?? "node", ["--env-file-if-exists=.env", opts.entry ?? join("src", "main.ts")], {
    cwd: opts.serverDir,
    // Our port and token win over the user's server/.env: Node's --env-file never overrides set variables.
    env: { ...env, PORT: String(port), GATEWAY_TOKEN: token },
    // The IPC channel carries the shutdown request (a kill on Windows can't be caught) and tells the gateway
    // to exit if the app dies.
    stdio: ["ignore", "pipe", "pipe", "ipc"],
    windowsHide: true,
  });

  const recentErrors: string[] = [];
  let failure: string | undefined;
  let running = true;
  const exited = new Promise<void>((resolve) => {
    // "close", not "exit": it waits for stdout and stderr to drain, so the last error lines are in.
    child.once("close", (code, signal) => {
      failure ??= `The gateway exited (${signal ?? `code ${code}`}) before it was ready.`;
      running = false;
      resolve();
    });
    // Spawning failed (no node on PATH, say): there may be no close event.
    child.once("error", (err) => {
      failure ??= `Couldn't start the gateway: ${err.message}`;
      running = false;
      resolve();
    });
  });

  // Both are pipes (see stdio above); the types allow null only because stdio is configurable.
  const { stdout, stderr } = child;
  if (!stdout || !stderr) throw new Error("The gateway's output pipes weren't created");
  createInterface({ input: stdout }).on("line", (line) => log(`[gateway] ${line}`));
  createInterface({ input: stderr }).on("line", (line) => {
    log(`[gateway] ${line}`);
    recentErrors.push(line);
    if (recentErrors.length > 10) recentErrors.shift();
  });

  /** Graceful: ask first, so runs can record their end. A gateway that never got ready has none: kill it. */
  const stop = async (graceful = true) => {
    if (!running) return;
    if (graceful && child.connected) {
      child.send({ type: "shutdown" });
      if (await settlesWithin(exited, STOP_GRACE_MS)) return;
      log("[gateway] didn't stop when asked; killing it");
    }
    child.kill();
    if (await settlesWithin(exited, KILL_WAIT_MS)) return;
    child.kill("SIGKILL");
    await settlesWithin(exited, KILL_WAIT_MS);
  };

  const client = new GatewayClient({ baseUrl: `http://127.0.0.1:${port}`, token });
  try {
    await waitUntilHealthy(client, timeoutMs, opts.signal, () =>
      failure ? [failure, ...recentErrors.slice(-3)].join("\n") : undefined,
    );
  } catch (err) {
    await stop(false);
    if (recentErrors.some((line) => line.includes("EADDRINUSE"))) throw new PortTakenError(port);
    throw err;
  }
  return { client, token, spawned: true, detached: false, exited, stop: () => stop(true) };
}

/**
 * Polls /health until it answers. Fails at once when `failed` reports a reason, the token is refused, or the
 * signal fires.
 */
async function waitUntilHealthy(
  client: GatewayClient,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  failed: () => string | undefined,
) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (signal?.aborted) throw new Error("Stopped while the gateway was starting.");
    const reason = failed();
    if (reason) throw new Error(reason);
    const attempt = signal ? AbortSignal.any([signal, AbortSignal.timeout(1000)]) : AbortSignal.timeout(1000);
    if (await client.health(attempt)) return;
    if (Date.now() > deadline) {
      throw new Error(`The gateway at ${client.baseUrl} didn't answer within ${Math.round(timeoutMs / 1000)} s.`);
    }
    await sleep(100, signal);
  }
}

/** A port nothing is listening on right now. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => (port ? resolve(port) : reject(new Error("Couldn't find a free port"))));
    });
  });
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}

async function settlesWithin(p: Promise<void>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((r) => {
    timer = setTimeout(() => r(false), ms);
  });
  try {
    return await Promise.race([p.then(() => true as const), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** How long an adopted gateway gets to answer before it's taken for stale. */
const ADOPT_TIMEOUT_MS = 3000;

/** A background gateway: the one a previous start left running, or a new one that outlives the app. */
async function startBackground(
  opts: StartGatewayOptions,
  bg: { lockFile: string; logFile: string; version: string },
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  log: (line: string) => void,
): Promise<GatewayHandle> {
  const lock = readLock(bg.lockFile);
  if (lock && isAlive(lock.pid)) {
    const client = new GatewayClient({ baseUrl: `http://127.0.0.1:${lock.port}`, token: lock.token });
    const healthy = await waitUntilHealthy(client, ADOPT_TIMEOUT_MS, opts.signal, () => undefined).then(
      () => true,
      () => false,
    );
    if (healthy && lock.version === bg.version) {
      log(`[gateway] adopted the background gateway on port ${lock.port} (pid ${lock.pid})`);
      return detachedHandle(client, lock.token, lock.pid, false, log);
    }
    if (healthy) {
      // The app was updated: the old gateway makes way, its runs recorded as interrupted as on any quit.
      log(`[gateway] the background gateway is version ${lock.version}; restarting it as ${bg.version}`);
      await detachedHandle(client, lock.token, lock.pid, false, log).stop();
    } else {
      log(`[gateway] the background gateway (pid ${lock.pid}) isn't answering; starting a new one`);
    }
  }
  if (lock) removeLock(bg.lockFile, lock.pid);

  const port = await freePort();
  const token = randomBytes(32).toString("hex");
  mkdirSync(dirname(bg.logFile), { recursive: true });
  const out = openSync(bg.logFile, "a");
  let child: ReturnType<typeof spawn>;
  try {
    child = spawn(opts.node ?? "node", ["--env-file-if-exists=.env", opts.entry ?? join("src", "main.ts")], {
      cwd: opts.serverDir,
      env: {
        ...env,
        PORT: String(port),
        GATEWAY_TOKEN: token,
        GATEWAY_LOCK: bg.lockFile,
        GATEWAY_VERSION: bg.version,
      },
      // Its own process group and no IPC channel: it keeps running when the app quits.
      detached: true,
      stdio: ["ignore", out, out],
      windowsHide: true,
    });
  } finally {
    closeSync(out);
  }
  let failure: string | undefined;
  child.once("exit", (code, signal) => {
    failure ??= `The gateway exited (${signal ?? `code ${code}`}) before it was ready. Its log: ${bg.logFile}`;
  });
  child.once("error", (err) => {
    failure ??= `Couldn't start the gateway: ${err.message}`;
  });
  child.unref();
  const pid = child.pid;
  const client = new GatewayClient({ baseUrl: `http://127.0.0.1:${port}`, token });
  try {
    await waitUntilHealthy(client, timeoutMs, opts.signal, () =>
      failure ? `${failure}\n${lastLines(bg.logFile)}` : undefined,
    );
  } catch (err) {
    if (pid) killQuietly(pid);
    throw err;
  }
  if (!pid) throw new Error("The gateway started without a process id.");
  log(`[gateway] started in the background on port ${port} (pid ${pid}); its log: ${bg.logFile}`);
  return detachedHandle(client, token, pid, true, log);
}

/** A gateway that isn't this app's child: asked to stop over HTTP, watched by its process id. */
function detachedHandle(
  client: GatewayClient,
  token: string,
  pid: number,
  spawned: boolean,
  log: (line: string) => void,
): GatewayHandle {
  const exited = new Promise<void>((resolve) => {
    const timer = setInterval(() => {
      if (isAlive(pid)) return;
      clearInterval(timer);
      resolve();
    }, 2000);
    timer.unref();
  });
  const gone = async (ms: number) => {
    const deadline = Date.now() + ms;
    while (isAlive(pid)) {
      if (Date.now() > deadline) return false;
      await sleep(100);
    }
    return true;
  };
  const stop = async () => {
    if (!isAlive(pid)) return;
    try {
      const res = await fetch(`${client.baseUrl}/api/v1/gateway/shutdown`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(KILL_WAIT_MS),
      });
      if (!res.ok) log(`[gateway] asked to stop, it said ${res.status}`);
    } catch (err) {
      log(`[gateway] couldn't ask it to stop: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (await gone(STOP_GRACE_MS)) return;
    log("[gateway] didn't stop when asked; killing it");
    killQuietly(pid);
    await gone(KILL_WAIT_MS);
  };
  return { client, token, spawned, detached: true, exited, stop };
}

function killQuietly(pid: number): void {
  try {
    process.kill(pid);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ESRCH") console.warn(`Couldn't stop process ${pid}`, err);
  }
}

/** The end of a log, for an error message. */
function lastLines(file: string): string {
  try {
    return readFileSync(file, "utf8").trimEnd().split("\n").slice(-3).join("\n");
  } catch {
    return "";
  }
}
