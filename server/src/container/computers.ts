// Bot computers as containers (#100): one per bot, its workspace folder mounted as /home/box, kept running between
// runs. Commands reach it through `exec`; files live in the mounted folder, so they outlast the container.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { BotComputer, ComputerManager } from "../computer.ts";
import { checkBotId, LocalFolderComputers } from "../computer.ts";
import type { SandboxRef } from "../types.ts";
import type { ContainerCli } from "./runtime.ts";

export const BOX_HOME = "/home/box";
/** How long a first image build may take. */
const BUILD_TIMEOUT_MS = 15 * 60_000;

/** The image's tag: a changed Dockerfile gets a new one, so it's rebuilt. */
export function imageTag(dockerfile: string): string {
  return `smartyprompts-box:${createHash("sha256").update(dockerfile).digest("hex").slice(0, 12)}`;
}

export const containerName = (botId: string) => `smartyprompts-${botId}`;

/** The arguments that create a bot's container. */
export function createArgs(botId: string, workspaceDir: string, image: string): string[] {
  return [
    "create",
    "--name",
    containerName(botId),
    "--hostname",
    botId,
    "--label",
    `smartyprompts.bot=${botId}`,
    "--mount",
    `type=bind,source=${workspaceDir},target=${BOX_HOME}`,
    "-w",
    BOX_HOME,
    "--security-opt",
    "no-new-privileges",
    image,
    "sleep",
    "infinity",
  ];
}

interface Inspected {
  running: boolean;
  image: string;
  mountSource: string;
}

/** What `inspect` says about a container, in the parts we compare; undefined if it can't be read. */
export function readInspect(json: string): Inspected | undefined {
  try {
    const parsed: unknown = JSON.parse(json);
    const first = Array.isArray(parsed) ? parsed[0] : parsed;
    if (typeof first !== "object" || first === null) return undefined;
    const c = first as {
      State?: { Running?: boolean };
      Config?: { Image?: string };
      ImageName?: string;
      Mounts?: { Destination?: string; Source?: string }[];
    };
    const mount = (c.Mounts ?? []).find((m) => m.Destination === BOX_HOME);
    return {
      running: c.State?.Running === true,
      image: c.Config?.Image ?? c.ImageName ?? "",
      mountSource: mount?.Source ?? "",
    };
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

  constructor(dataDir: string, cli: ContainerCli, dockerfileDir: string) {
    this.folders = new LocalFolderComputers(dataDir);
    this.cli = cli;
    this.dockerfileDir = dockerfileDir;
  }

  ensure(botId: string): Promise<BotComputer> {
    try {
      checkBotId(botId);
    } catch (err) {
      return Promise.reject(err);
    }
    const running = this.pending.get(botId);
    if (running) return running;
    const work = this.ensureNow(botId).finally(() => this.pending.delete(botId));
    this.pending.set(botId, work);
    return work;
  }

  private async ensureNow(botId: string): Promise<BotComputer> {
    const { workspaceDir } = await this.folders.ensure(botId);
    const image = await this.ensureImage();
    const name = containerName(botId);
    const found = await this.cli.attempt(["container", "inspect", name]);
    const current = found.code === 0 ? readInspect(found.stdout) : undefined;
    const fresh = current !== undefined && current.image === image && sameFolder(current.mountSource, workspaceDir);
    if (!fresh) {
      // Missing, or out of date (a new image, or the data folder moved). Its files are in the workspace, so an old
      // one is simply replaced.
      if (current) await this.cli.must(["rm", "-f", name]);
      await this.cli.must(createArgs(botId, workspaceDir, image));
    }
    if (!fresh || !current.running) await this.cli.must(["start", name]);
    return { workspaceDir, sandbox: this.sandbox(name) };
  }

  /** Builds the image once per gateway (and only when the runtime doesn't have it). */
  private ensureImage(): Promise<string> {
    this.image ??= (async () => {
      const dockerfile = readFileSync(join(this.dockerfileDir, "Dockerfile"), "utf8");
      const tag = imageTag(dockerfile);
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

  private sandbox(name: string): SandboxRef {
    return { cli: this.cli.command, container: name, home: BOX_HOME, shell: "bash" };
  }

  async remove(botId: string): Promise<void> {
    checkBotId(botId);
    const r = await this.cli.attempt(["rm", "-f", containerName(botId)]);
    if (r.code !== 0 && !/no such container|no container with name/i.test(r.stderr)) {
      throw new Error(`Couldn't remove the bot's container: ${r.stderr.trim()}`);
    }
    await this.folders.remove(botId);
  }

  /** Stops every bot container (the gateway's shutdown); the next ensure starts them again. */
  async stopAll(): Promise<void> {
    const r = await this.cli.attempt(["ps", "-q", "--filter", "label=smartyprompts.bot"]);
    const ids = r.stdout.split(/\s+/).filter(Boolean);
    if (ids.length) await this.cli.attempt(["stop", "-t", "2", ...ids], 30_000);
  }
}

/** The repo's image folder, from the server's own location. */
export const DEFAULT_IMAGE_DIR = resolve(import.meta.dirname, "..", "..", "..", "container", "box");
