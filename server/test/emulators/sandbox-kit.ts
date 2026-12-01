// Shared parts of the cloud sandbox emulators (#170): a sandbox is a temporary folder, and its commands are real
// child processes so abort and timeout are real. `js '<code>'` runs with Node (the contract's commands, the same on
// every OS); `mkdir -p <dir>` is done here; anything else goes to sh.
import { type ChildProcess, type SpawnOptions, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";

/** Splits a POSIX command line (plain words and single-quoted parts) into words. */
export function shellWords(line: string): string[] {
  const words: string[] = [];
  let cur = "";
  let inWord = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i] ?? "";
    if (c === "'") {
      const end = line.indexOf("'", i + 1);
      if (end < 0) throw new Error("unterminated quote");
      cur += line.slice(i + 1, end);
      i = end;
      inWord = true;
    } else if (c === '"') {
      const end = line.indexOf('"', i + 1);
      if (end < 0) throw new Error("unterminated quote");
      cur += line.slice(i + 1, end);
      i = end;
      inWord = true;
    } else if (/\s/.test(c)) {
      if (inWord) words.push(cur);
      cur = "";
      inWord = false;
    } else {
      cur += c;
      inWord = true;
    }
  }
  if (inWord) words.push(cur);
  return words;
}

export class FakeSandbox {
  readonly root = mkdtempSync(join(tmpdir(), "sandbox-emu-"));
  readonly home: string;

  constructor(home: string) {
    this.home = home;
  }

  /** The host path of an absolute sandbox path inside the home; undefined for anything else. */
  host(path: string): string | undefined {
    const p = posix.normalize(path.startsWith("/") ? path : posix.join(this.home, path));
    if (p !== this.home && !p.startsWith(`${this.home}/`)) return undefined;
    return join(this.root, ...p.slice(this.home.length).split("/").filter(Boolean));
  }

  /** Starts a command line; `mkdir -p` is done at once (undefined child). */
  start(line: string, cwd: string, env: Readonly<Record<string, string>>): ChildProcess | undefined {
    const words = shellWords(line);
    const hostCwd = this.host(cwd) ?? this.root;
    mkdirSync(hostCwd, { recursive: true });
    if (words[0] === "mkdir" && words[1] === "-p") {
      for (const d of words.slice(2)) {
        const h = this.host(d);
        if (h) mkdirSync(h, { recursive: true });
      }
      return undefined;
    }
    const opts: SpawnOptions = { cwd: hostCwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] };
    if (words[0] === "js") return spawn(process.execPath, ["-e", words[1] ?? ""], opts);
    return spawn("sh", ["-c", line], opts);
  }

  remove(): void {
    // Retries: on Windows a just-killed command can hold its folder for a moment.
    rmSync(this.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}

export async function body(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

export function sendJson(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(value));
}

/** A recorded exchange from a vendor's reference: the request, and the response's shape to compare. */
export interface Recorded {
  source: string;
  request: { method: string; path: string; body?: unknown };
  response: { status: number; body: unknown };
}

/** The field names and JSON types of a value, as "a.b: string" lines, for drift tests. */
export function shape(value: unknown, prefix = ""): string[] {
  if (Array.isArray(value)) return value.length ? shape(value[0], `${prefix}[]`) : [`${prefix}[]: array`];
  if (value !== null && typeof value === "object") {
    return Object.entries(value).flatMap(([k, v]) => shape(v, prefix ? `${prefix}.${k}` : k));
  }
  return [`${prefix}: ${value === null ? "null" : typeof value}`];
}

/** The reference's fields missing from `got`, or of another type (a null in either may be a value in the other). */
export function shapeDrift(reference: unknown, got: unknown): string[] {
  const have = shape(got);
  return shape(reference).filter((field) => {
    const name = field.slice(0, field.lastIndexOf(":"));
    return !have.some(
      (h) => h === field || (h.startsWith(`${name}: `) && (field.endsWith("null") || h.endsWith("null"))),
    );
  });
}
