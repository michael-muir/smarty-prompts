// The Docker/Podman sandbox provider (#166): the bot containers of #100, #29 and #106 behind SandboxProvider. A thin
// layer over server/src/container/, so containers behave exactly as before.
import { randomBytes } from "node:crypto";
import { cp, mkdir, readdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { type ContainerComputers, containerName } from "../container/computers.ts";
import type { ContainerCli } from "../container/runtime.ts";
import { sandboxKill, sandboxSpawn } from "../container/sandbox.ts";
import { ExecPageBrowser } from "./browser.ts";
import type {
  ExecRequest,
  ExecResult,
  ExecSink,
  SandboxDesktop,
  SandboxEntry,
  SandboxFiles,
  SandboxHandle,
  SandboxPageBrowser,
  SandboxProvider,
} from "./types.ts";

/** How long a command may run when the request doesn't say. */
const DEFAULT_EXEC_TIMEOUT_MS = 10 * 60_000;
/** After a kill, how long to wait for the command's pipes to close before reporting it ended anyway. */
const KILL_GRACE_MS = 2000;

export class DockerSandboxProvider implements SandboxProvider {
  readonly id = "docker";
  readonly files: SandboxFiles = hostFolderFiles;
  readonly desktop: SandboxDesktop;
  /** The image's Chromium, over DevTools inside the container (#169). */
  readonly pageBrowser: SandboxPageBrowser = new ExecPageBrowser(this);
  private readonly computers: ContainerComputers;
  private readonly cli: ContainerCli;

  constructor(computers: ContainerComputers, cli: ContainerCli) {
    this.computers = computers;
    this.cli = cli;
    this.desktop = {
      liveSession: (h: SandboxHandle, signal: AbortSignal) => this.computers.desktop(h.botId, signal),
    };
  }

  async ensure(botId: string, signal: AbortSignal): Promise<SandboxHandle> {
    const { workspaceDir, sandbox } = await this.computers.ensure(botId, signal);
    if (!sandbox) throw new Error("The bot's computer isn't a container.");
    return { botId, provider: this.id, home: sandbox.home, workspaceDir, ref: sandbox };
  }

  /** Puts the container to sleep, as the idle check does (#29); its workspace is a host folder, so it's kept. */
  async stop(h: SandboxHandle, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const r = await this.cli.attempt(["stop", "-t", "2", containerName(h.botId)], 30_000, signal);
    if (r.code !== 0 && !/no such container|no container with name/i.test(r.stderr)) {
      throw new Error(`Couldn't stop ${h.botId}'s computer: ${r.stderr.trim() || `exit code ${r.code}`}`);
    }
  }

  async destroy(h: SandboxHandle, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    await this.computers.remove(h.botId);
  }

  exec(h: SandboxHandle, req: ExecRequest, out: ExecSink, signal: AbortSignal): Promise<ExecResult> {
    const ref = h.ref;
    if (!ref) return Promise.reject(new Error("The bot's computer isn't a container."));
    if (signal.aborted) return Promise.resolve({ exitCode: null, timedOut: false, aborted: true });
    const tag = randomBytes(8).toString("hex");
    const child = sandboxSpawn(ref, req.argv, {
      tag,
      ...(req.env ? { env: req.env } : {}),
      ...(req.cwd ? { cwd: req.cwd } : {}),
    });
    child.stdin?.end(); // nothing to read: a command waiting on input gets end of file
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => out.stdout(chunk));
    child.stderr?.on("data", (chunk: string) => out.stderr(chunk));

    return new Promise((done) => {
      let timedOut = false;
      let aborted = false;
      let settled = false;
      let grace: ReturnType<typeof setTimeout> | undefined;
      const finish = (exitCode: number | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearTimeout(grace);
        signal.removeEventListener("abort", onAbort);
        done({ exitCode: timedOut || aborted ? null : exitCode, timedOut, aborted });
      };
      const kill = () => {
        void sandboxKill(ref, tag);
        child.kill();
        grace = setTimeout(() => finish(null), KILL_GRACE_MS);
      };
      const onAbort = () => {
        aborted = true;
        kill();
      };
      const timer = setTimeout(() => {
        timedOut = true;
        kill();
      }, req.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS);
      signal.addEventListener("abort", onAbort, { once: true });
      child.on("error", (err) => {
        out.stderr(`Couldn't run the command: ${err.message}\n`);
        finish(null);
      });
      child.on("close", (code) => finish(code));
    });
  }
}

/** The workspace path of `path`, refusing one that leaves the workspace. */
export function insideWorkspace(workspaceDir: string, path: string): string {
  if (isAbsolute(path) || /^[a-z]:/i.test(path) || path.includes("\\") || path.split("/").includes("..")) {
    throw new Error(`"${path}" isn't a path inside the workspace.`);
  }
  const root = resolve(workspaceDir);
  const full = resolve(root, ...path.split("/").filter(Boolean));
  const rel = relative(root, full);
  if (rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)) {
    throw new Error(`"${path}" isn't a path inside the workspace.`);
  }
  return full;
}

/**
 * insideWorkspace, also through symlinks: the container can make a link in the mounted folder that points anywhere
 * on this host, so the deepest part of the path that exists must really be inside the workspace.
 */
export async function realInsideWorkspace(workspaceDir: string, path: string): Promise<string> {
  const full = insideWorkspace(workspaceDir, path);
  const root = await realpath(workspaceDir);
  let probe = full;
  for (;;) {
    try {
      const real = await realpath(probe);
      const rel = relative(root, real);
      if (rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)) {
        throw new Error(`"${path}" isn't a path inside the workspace.`);
      }
      return full;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT" || probe === dirname(probe)) throw err;
      probe = dirname(probe);
    }
  }
}

/** Files of a workspace that is a folder on this host (a container's bind mount, or the local computer). */
export const hostFolderFiles: SandboxFiles = {
  async list(h, path, signal) {
    signal.throwIfAborted();
    const dir = await realInsideWorkspace(h.workspaceDir, path);
    const entries: SandboxEntry[] = [];
    for (const d of await readdir(dir, { withFileTypes: true })) {
      if (!d.isFile() && !d.isDirectory()) continue;
      const size = d.isFile() ? (await stat(resolve(dir, d.name))).size : 0;
      entries.push({ name: d.name, kind: d.isFile() ? "file" : "dir", size });
    }
    return entries.sort((a, b) => a.name.localeCompare(b.name));
  },
  async read(h, path, signal) {
    return new Uint8Array(await readFile(await realInsideWorkspace(h.workspaceDir, path), { signal }));
  },
  async write(h, path, data, signal) {
    const file = await realInsideWorkspace(h.workspaceDir, path);
    signal.throwIfAborted();
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, data, { signal });
  },
  async importWorkspace(h, fromDir, signal) {
    signal.throwIfAborted();
    if (resolve(fromDir) === resolve(h.workspaceDir)) return;
    await cp(fromDir, h.workspaceDir, { recursive: true, force: true });
  },
  async exportWorkspace(h, toDir, signal) {
    signal.throwIfAborted();
    if (resolve(toDir) === resolve(h.workspaceDir)) return;
    await mkdir(toDir, { recursive: true });
    await cp(h.workspaceDir, toDir, { recursive: true, force: true });
  },
};
