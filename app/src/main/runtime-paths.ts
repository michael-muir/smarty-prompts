// Where the gateway and helper run from (#46): the repo and `node` in development; the app's resources and Electron's
// own Node when installed, with the gateway's data in the user's app data (an installed app's folder is replaced on
// update, and may not be writable). No Electron imports, so it's testable with plain Node.
import { join } from "node:path";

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
}

export interface Runtime {
  serverDir: string;
  /** The Node that runs the gateway and the helper. */
  node: string;
  /** Their environment: this process's, plus what an installed app needs. */
  env: NodeJS.ProcessEnv;
}

export function runtimeFor(i: RuntimeInput): Runtime {
  if (!i.packaged) return { serverDir: join(i.appPath, "..", "server"), node: "node", env: i.env };
  return {
    serverDir: join(i.resourcesPath, "server"),
    node: i.execPath,
    env: { ...i.env, ELECTRON_RUN_AS_NODE: "1", DATA_DIR: i.env.DATA_DIR || join(i.userData, "gateway-data") },
  };
}
