// The background gateway's lock file (issue 161): where a gateway that outlives the app window says it is, so the
// next app start can adopt it. Holds the launch token, so it's owner-only, like the data folder it sits in.
import { chmodSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";

export interface GatewayLock {
  pid: number;
  port: number;
  token: string;
  startedAt: string;
  /** The gateway's version (the app's, when the app started it). */
  version: string;
}

export function parseLock(text: string): GatewayLock | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof raw !== "object" || raw === null) return undefined;
  const r = raw as Record<string, unknown>;
  const { pid, port, token, startedAt, version } = r;
  if (!Number.isInteger(pid) || typeof pid !== "number" || pid <= 0) return undefined;
  if (!Number.isInteger(port) || typeof port !== "number" || port <= 0 || port > 65535) return undefined;
  if (typeof token !== "string" || token.length < 16) return undefined;
  if (typeof startedAt !== "string" || typeof version !== "string") return undefined;
  return { pid, port, token, startedAt, version };
}

/** The lock, or undefined when there's none or it's damaged. */
export function readLock(file: string): GatewayLock | undefined {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") console.warn(`Couldn't read ${file}`, err);
    return undefined;
  }
  return parseLock(text);
}

export function writeLock(file: string, lock: GatewayLock): void {
  const temp = `${file}.tmp`;
  writeFileSync(temp, `${JSON.stringify(lock)}\n`, { mode: 0o600 });
  if (process.platform !== "win32") chmodSync(temp, 0o600);
  renameSync(temp, file);
}

/** Removes the lock if it's this process's (or `pid`'s): never one a newer gateway wrote. */
export function removeLock(file: string, pid: number = process.pid): void {
  const lock = readLock(file);
  if (lock && lock.pid !== pid) return;
  rmSync(file, { force: true });
}

/** Whether a process with this id is running (and visible to this user). */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: it exists, it's someone else's.
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}
