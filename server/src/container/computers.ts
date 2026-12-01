// Bot computers as containers (#100): one per bot, its workspace folder mounted as /home/box, kept running between
// runs. Commands reach it through `exec`; files live in the mounted folder, so they outlast the container.
import { createHash, randomInt } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { BotComputer, ComputerManager } from "../computer.ts";
import { checkBotId, LocalFolderComputers } from "../computer.ts";
import type { SandboxRef } from "../types.ts";
import type { ContainerCli } from "./runtime.ts";
import { SIGNIN_MOUNT } from "./signin.ts";

export const BOX_HOME = "/home/box";
/** How long a first image build may take. */
const BUILD_TIMEOUT_MS = 15 * 60_000;

/** The image's tag: a changed Dockerfile gets a new one, so it's rebuilt. */
export function imageTag(dockerfile: string, ...others: readonly string[]): string {
  const h = createHash("sha256").update(dockerfile);
  for (const o of others) h.update("\0").update(o);
  return `smartyprompts-box:${h.digest("hex").slice(0, 12)}`;
}

/** The image's tag from every file in its build folder (the Dockerfile and what it copies), in name order. */
export function imageTagOf(dir: string): string {
  const names = readdirSync(dir)
    .filter((n) => n !== "Dockerfile")
    .sort();
  return imageTag(
    readFileSync(join(dir, "Dockerfile"), "utf8"),
    ...names.map((n) => `${n}\0${readFileSync(join(dir, n), "utf8")}`),
  );
}

export const containerName = (botId: string) => `smartyprompts-${botId}`;

/** The desktop's WebSocket port inside the container (websockify in desktop.sh). */
export const DESKTOP_PORT = 6080;

/** A new VNC password: VNC uses at most 8 characters. */
export function vncPassword(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  // randomInt picks each character evenly (a byte modulo the length would favour some).
  return Array.from({ length: 8 }, () => chars[randomInt(chars.length)]).join("");
}

/**
 * Mounts and settings a container is created with; a container of another layout is replaced. 2: the sign-in mount.
 * 3: the desktop (#106), its WebSocket port published on 127.0.0.1 and its VNC password.
 */
export const LAYOUT = "3";
const LAYOUT_LABEL = "smartyprompts.layout";

/** The label that records which folder a container mounts, as we gave it (runtimes report mounts in their own form). */
export const WORKSPACE_LABEL = "smartyprompts.workspace";

/**
 * The arguments that create a bot's container. `user` ("uid:gid") runs its commands as the host's user, where the
 * runtime would otherwise make the files they write root's on the host (Docker on Linux).
 */
export function createArgs(
  botId: string,
  workspaceDir: string,
  image: string,
  user?: string,
  signinDir = join(dirname(workspaceDir), "signin"),
): string[] {
  // --mount is comma-separated, and Podman can't quote a field, so a comma in the path can't be mounted.
  if (workspaceDir.includes(",")) {
    throw new Error(
      `The bots' data folder (${workspaceDir}) has a comma in its path, which Docker and Podman can't mount. Move it to a path without one.`,
    );
  }
  return [
    "create",
    "--name",
    containerName(botId),
    "--hostname",
    botId,
    "--label",
    `smartyprompts.bot=${botId}`,
    "--label",
    `${WORKSPACE_LABEL}=${workspaceDir}`,
    "--label",
    `${LAYOUT_LABEL}=${LAYOUT}`,
    ...(user ? ["--user", user] : []),
    "--mount",
    `type=bind,source=${workspaceDir},target=${BOX_HOME}`,
    "--mount",
    `type=bind,source=${signinDir},target=${SIGNIN_MOUNT}`,
    "-w",
    BOX_HOME,
    "--security-opt",
    "no-new-privileges",
    // The desktop's WebSocket, on a free port of this computer, reachable only from it (#106).
    "-p",
    `127.0.0.1::${DESKTOP_PORT}`,
    // Its VNC password: the value comes from the CLI's environment, never this command line.
    "-e",
    "VNC_PASSWORD",
    image,
  ];
}

interface Inspected {
  running: boolean;
  image: string;
  mountSource: string;
  /** The folder we created it with (our label); "" for one made before the label. */
  workspace: string;
  /** Its layout (our label); "" for one made before layouts. */
  layout: string;
}

/** An image name without the registry prefixes runtimes add (Podman: localhost/; Docker Hub: docker.io/library/). */
export function normImage(name: string): string {
  return name.replace(/^(localhost\/|docker\.io\/library\/|docker\.io\/)/, "");
}

/** What `inspect` says about a container, in the parts we compare; undefined if it can't be read. */
export function readInspect(json: string): Inspected | undefined {
  try {
    const parsed: unknown = JSON.parse(json);
    const first = Array.isArray(parsed) ? parsed[0] : parsed;
    if (typeof first !== "object" || first === null) return undefined;
    const c = first as {
      State?: { Running?: boolean };
      Config?: { Image?: string; Labels?: Record<string, string> | null };
      ImageName?: string;
      Mounts?: { Destination?: string; Source?: string }[];
    };
    const mount = (c.Mounts ?? []).find((m) => m.Destination === BOX_HOME);
    return {
      running: c.State?.Running === true,
      image: c.Config?.Image ?? c.ImageName ?? "",
      mountSource: mount?.Source ?? "",
      workspace: c.Config?.Labels?.[WORKSPACE_LABEL] ?? "",
      layout: c.Config?.Labels?.[LAYOUT_LABEL] ?? "",
    };
  } catch {
    return undefined;
  }
}

/**
 * The command that waits, inside the container, until the desktop's WebSocket listens: every 200 ms for up to 15 s.
 * Checked inside because the runtime's port forwarder takes connections on this computer before websockify is up.
 */
export const READY_CHECK = [
  "bash",
  "-c",
  // VNC (5900) and its WebSocket (6080) both: websockify can listen before x11vnc does, and then closes the client.
  `for _ in $(seq 75); do (exec 3<>/dev/tcp/127.0.0.1/5900) 2>/dev/null && (exec 3<>/dev/tcp/127.0.0.1/${DESKTOP_PORT}) 2>/dev/null && exit 0; sleep 0.2; done; exit 1`,
];

/** The VNC password a container was created with, from its inspect output (Config.Env). */
export function readPassword(json: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(json);
    const first = (Array.isArray(parsed) ? parsed[0] : parsed) as { Config?: { Env?: string[] } } | undefined;
    const entry = first?.Config?.Env?.find((e) => e.startsWith("VNC_PASSWORD="));
    return entry?.slice("VNC_PASSWORD=".length) || undefined;
  } catch {
    return undefined;
  }
}

/** Whether a mount's source is our folder. Runtimes report it in their own form (Podman on Windows: /mnt/d/…). */
export function sameFolder(reported: string, ours: string): boolean {
  const norm = (p: string) =>
    p
      .replace(/^\/mnt\/([a-z])\//i, (_m, d: string) => `${d}:/`)
      .replaceAll("\\", "/")
      .replace(/\/+$/, "")
      .toLowerCase();
  return norm(reported) === norm(ours);
}

export class ContainerComputers implements ComputerManager {
  private readonly folders: LocalFolderComputers;
  private readonly cli: ContainerCli;
  private readonly dockerfileDir: string;
  private image: Promise<string> | undefined;
  /** One ensure at a time per bot: two runs starting together mustn't both create its container. */
  private readonly pending = new Map<string, Promise<BotComputer>>();

  /** Told whenever a bot's computer is used. */
  private readonly onUse: (botId: string) => void;
  private readonly settled: (botId: string) => Promise<void>;
  /** Resolves once a container's desktop listens. */
  private readonly ready: (container: string, signal?: AbortSignal) => Promise<void>;
  /** The host user to run commands as ("uid:gid"), where the runtime would make root's files otherwise. */
  private readonly user: string | undefined;

  constructor(
    dataDir: string,
    cli: ContainerCli,
    dockerfileDir: string,
    opts: {
      runtime?: "docker" | "podman";
      user?: string;
      /** Waits until a container's desktop listens (tests skip it). */
      ready?: (container: string, signal?: AbortSignal) => Promise<void>;
      /** Told whenever a bot's computer is used, for sleep (#29). */
      onUse?: (botId: string) => void;
      /** Resolves once the computer isn't being put to sleep (#29). */
      settled?: (botId: string) => Promise<void>;
    } = {},
  ) {
    this.onUse = opts.onUse ?? (() => {});
    this.settled = opts.settled ?? (async () => {});
    this.ready =
      opts.ready ??
      (async (container, signal) => {
        signal?.throwIfAborted();
        const r = await this.cli.attempt(["exec", container, ...READY_CHECK], 20_000, signal);
        if (r.code !== 0) throw new Error("The bot's desktop didn't start.");
      });
    this.folders = new LocalFolderComputers(dataDir);
    this.cli = cli;
    this.dockerfileDir = dockerfileDir;
    this.user = opts.user ?? hostUser(opts.runtime ?? "docker");
  }

  ensure(botId: string, signal?: AbortSignal): Promise<BotComputer> {
    try {
      checkBotId(botId);
    } catch (err) {
      return Promise.reject(err);
    }
    this.onUse(botId);
    let work = this.pending.get(botId);
    if (!work) {
      work = this.ensureNow(botId).finally(() => this.pending.delete(botId));
      this.pending.set(botId, work);
    }
    // Stop ends this wait at once. The setup itself (a first image build can take minutes) carries on, shared, so
    // the next run finds it done.
    return signal ? untilAborted(work, signal) : work;
  }

  private async ensureNow(botId: string): Promise<BotComputer> {
    await this.settled(botId);
    const { workspaceDir } = await this.folders.ensure(botId);
    const image = await this.ensureImage();
    const name = containerName(botId);
    const found = await this.cli.attempt(["container", "inspect", name]);
    const current = found.code === 0 ? readInspect(found.stdout) : undefined;
    const signinDir = join(dirname(workspaceDir), "signin");
    mkdirSync(signinDir, { recursive: true });
    const fresh =
      current !== undefined &&
      current.layout === LAYOUT &&
      normImage(current.image) === normImage(image) &&
      (current.workspace ? current.workspace === workspaceDir : sameFolder(current.mountSource, workspaceDir));
    if (!fresh) {
      // Missing, out of date (a new image, or the data folder moved), or not readable. Its files are in the
      // workspace, so whatever has the name is simply replaced.
      await this.cli.attempt(["rm", "-f", name]);
      await this.cli.must(createArgs(botId, workspaceDir, image, this.user, signinDir), undefined, {
        VNC_PASSWORD: vncPassword(),
      });
    }
    if (!fresh || !current.running) await this.cli.must(["start", name]);
    return { workspaceDir, sandbox: this.sandbox(name, signinDir) };
  }

  /** Builds the image once per gateway (and only when the runtime doesn't have it). */
  private ensureImage(): Promise<string> {
    this.image ??= (async () => {
      const tag = imageTagOf(this.dockerfileDir);
      const has = await this.cli.attempt(["image", "inspect", tag]);
      if (has.code !== 0) {
        console.log(`Building the bot computer image ${tag} (once; this takes a minute)…`);
        await this.cli.must(["build", "-t", tag, this.dockerfileDir], BUILD_TIMEOUT_MS);
      }
      return tag;
    })().catch((err: unknown) => {
      this.image = undefined; // a failed build is tried again next time
      throw err;
    });
    return this.image;
  }

  used(botId: string): void {
    this.onUse(botId);
  }

  /** Whether the bot's container exists, and whether it's running. */
  async status(botId: string): Promise<"absent" | "asleep" | "awake"> {
    checkBotId(botId);
    const found = await this.cli.attempt(["container", "inspect", containerName(botId)]);
    const current = found.code === 0 ? readInspect(found.stdout) : undefined;
    return !current ? "absent" : current.running ? "awake" : "asleep";
  }

  /** Wakes the bot's computer (making it if need be) and returns where its desktop is and its password. */
  async desktop(botId: string, signal?: AbortSignal): Promise<{ port: number; password: string }> {
    await this.ensure(botId, signal);
    const found = await this.desktopInfo(botId);
    if (!found) throw new Error("The bot's desktop isn't available.");
    // A just-started container answers before its desktop does: wait until it listens.
    await this.ready(containerName(botId), signal);
    return found;
  }

  /**
   * Where a running container's desktop is, and its password, read without changing anything: a status check mustn't
   * recreate a container mid-run or start an image build. Undefined when it isn't running or can't be read.
   */
  async desktopInfo(botId: string): Promise<{ port: number; password: string } | undefined> {
    checkBotId(botId);
    const name = containerName(botId);
    const mapped = await this.cli.attempt(["port", name, String(DESKTOP_PORT)]);
    const inspected = await this.cli.attempt(["container", "inspect", name]);
    if (mapped.code !== 0 || inspected.code !== 0) return undefined;
    const port = Number(/:(\d+)\s*$/m.exec(mapped.stdout)?.[1]);
    const password = readPassword(inspected.stdout);
    return Number.isInteger(port) && port > 0 && password ? { port, password } : undefined;
  }

  private sandbox(name: string, signinDir: string): SandboxRef {
    const cliArgs = this.cli.args.length ? { cliArgs: this.cli.args } : {};
    return { cli: this.cli.command, ...cliArgs, container: name, home: BOX_HOME, shell: "bash", signinDir };
  }

  async remove(botId: string): Promise<void> {
    checkBotId(botId);
    const r = await this.cli.attempt(["rm", "-f", containerName(botId)]);
    if (r.code !== 0 && !/no such container|no container with name/i.test(r.stderr)) {
      // The runtime may be stopped. The bot still goes: a container left behind holds only a mount of a folder
      // that's being deleted, and a new bot with this id replaces it (ensure clears the name first).
      console.warn(`Couldn't remove ${containerName(botId)}: ${r.stderr.trim()}`);
    }
    await this.folders.remove(botId);
    // Its sign-in copies go with it.
    rmSync(join(dirname(this.folders.folderOf(botId)), "signin"), {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 100,
    });
  }

  /** Stops every bot container (the gateway's shutdown); the next ensure starts them again. */
  async stopAll(timeoutMs = 4000): Promise<void> {
    const r = await this.cli.attempt(["ps", "-q", "--filter", "label=smartyprompts.bot"], timeoutMs);
    const ids = r.stdout.split(/\s+/).filter(Boolean);
    if (ids.length) await this.cli.attempt(["stop", "-t", "1", ...ids], timeoutMs);
  }
}

/**
 * "uid:gid" of the host's user where commands should run as them: rootful Docker on Linux makes the files a root
 * command writes in the mount root's on the host. Rootless Podman maps root to the user already, and Docker Desktop
 * and the Podman machine (Windows, macOS) map ownership themselves.
 */
export function hostUser(runtime: "docker" | "podman", platform = process.platform): string | undefined {
  if (runtime !== "docker" || platform !== "linux") return undefined;
  const uid = process.getuid?.();
  const gid = process.getgid?.();
  return uid === undefined || gid === undefined || uid === 0 ? undefined : `${uid}:${gid}`;
}

/** `work`, or a rejection as soon as `signal` fires. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error("Stopped."));
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new Error("Stopped."));
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (err: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

/** The repo's image folder, from the server's own location. */
export const DEFAULT_IMAGE_DIR = resolve(import.meta.dirname, "..", "..", "..", "container", "box");
