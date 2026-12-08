// Finds a file a bridged reply links to inside the bot's workspace folder (#320); nothing outside it.
import { stat } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import type { WorkspaceFile } from "./stream.ts";

export async function workspaceFileIn(dir: string, rel: string): Promise<WorkspaceFile | undefined> {
  const root = resolve(dir);
  const path = resolve(root, ...rel.split("/"));
  const inside = relative(root, path);
  if (!inside || inside.startsWith("..") || isAbsolute(inside)) return undefined;
  try {
    const s = await stat(path);
    return s.isFile() ? { path, size: s.size } : undefined;
  } catch {
    // Not there (the reply named a file it didn't write): nothing to send.
    return undefined;
  }
}
