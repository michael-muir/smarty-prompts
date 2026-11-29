// Where the gateway and helper run from (#46): the repo and `node` in development, the app's resources when installed.
import { delimiter, join } from "node:path";

export interface RuntimeInput {
  packaged: boolean;
  /** `app.getAppPath()`: app/ in development. */
  appPath: string;
  /** `process.resourcesPath`: where an installed app keeps its extra files. */
  resourcesPath: string;
  /** `process.execPath`: the app's own binary, which runs as Node with ELECTRON_RUN_AS_NODE. */
  execPath: string;
  userData: string;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  home: string;
}

export interface Runtime {
  serverDir: string;
  /** The Node that runs the gateway and the helper. */
  node: string;
  /** Their environment: this process's, plus what an installed app needs. */
  env: NodeJS.ProcessEnv;
}

/**
 * Where tools a bot's computer and providers need (podman, docker, codex, cursor-agent) are installed on macOS and
 * Linux. An app opened from the Dock or a desktop menu gets the system's minimal PATH, not the user's shell's.
 */
export function toolFolders(platform: NodeJS.Platform, home: string): string[] {
  if (platform === "darwin") {
    return ["/opt/homebrew/bin", "/usr/local/bin", "/opt/podman/bin", join(home, ".local", "bin")];
  }
  if (platform === "linux") return ["/usr/local/bin", join(home, ".local", "bin")];
  return [];
}

export function runtimeFor(i: RuntimeInput): Runtime {
  if (!i.packaged) return { serverDir: join(i.appPath, "..", "server"), node: "node", env: i.env };
  // The gateway's data lives with the user's app data: an installed app's folder is replaced on update, and may not
  // be writable.
  const have = (i.env.PATH ?? "").split(delimiter).filter(Boolean);
  const extra = toolFolders(i.platform, i.home).filter((d) => !have.includes(d));
  return {
    serverDir: join(i.resourcesPath, "server"),
    node: i.execPath,
    env: {
      ...i.env,
      ELECTRON_RUN_AS_NODE: "1",
      DATA_DIR: i.env.DATA_DIR || join(i.userData, "gateway-data"),
      ...(extra.length ? { PATH: [...have, ...extra].join(delimiter) } : {}),
    },
  };
}
