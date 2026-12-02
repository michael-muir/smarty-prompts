// Gateway tools (#164): reading, writing, editing, listing and searching files inside the bot's workspace.
import { lstatSync, realpathSync } from "node:fs";
import { glob, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, matchesGlob, relative, resolve, sep } from "node:path";
import { labelPath } from "../display-path.ts";
import type { RunRemote } from "../types.ts";
import { optInt, optStr, short, str, type Tool, type ToolContext, ToolInputError } from "./types.ts";

const MAX_READ_BYTES = 100_000;
const MAX_RANGE_FILE_BYTES = 50_000_000;
const MAX_LIST = 500;
const MAX_MATCHES = 200;
const MAX_SEARCH_FILE_BYTES = 1_000_000;
const SKIP_DIRS = new Set([".git", "node_modules"]);

const isInside = (root: string, target: string) => {
  const rel = relative(root, target);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
};

const exists = (p: string) => {
  try {
    lstatSync(p); // lstat, so a dangling symlink counts as existing and gets checked
    return true;
  } catch {
    return false;
  }
};

/**
 * Resolves `path` against the workspace and refuses anything outside it, including through symlinks.
 * For a path that doesn't exist yet, its nearest existing ancestor is checked. A symlink whose target can't be
 * resolved (dangling) is refused, because writing through it could land anywhere.
 */
export function resolveInWorkspace(workspaceDir: string, path: string): string {
  const root = realpathSync(workspaceDir);
  const target = resolve(root, path);
  if (!isInside(root, target)) throw new ToolInputError(`${path} is outside the workspace.`);
  let existing = target;
  while (!exists(existing)) existing = dirname(existing);
  let real: string;
  try {
    real = realpathSync(existing);
  } catch {
    throw new ToolInputError(`${path} goes through a link that can't be resolved.`);
  }
  if (!isInside(root, real)) throw new ToolInputError(`${path} is outside the workspace.`);
  return target;
}

export const toPosix = (p: string) => p.split(sep).join("/");

/** A workspace path in a cloud sandbox (#170), as its provider takes it; one that leaves the workspace is refused. */
function remotePath(path: string): string {
  if (isAbsolute(path) || /^[a-z]:/i.test(path) || path.includes("\\") || path.split("/").includes("..")) {
    throw new ToolInputError(`${path} is outside the workspace.`);
  }
  return path
    .split("/")
    .filter((p) => p && p !== ".")
    .join("/");
}

/** A file's bytes, from the cloud sandbox or the workspace folder. */
async function readBytes(ctx: ToolContext, path: string): Promise<Buffer> {
  if (ctx.remote) return Buffer.from(await ctx.remote.read(remotePath(path), ctx.signal));
  const file = resolveInWorkspace(ctx.workspaceDir, path);
  if (!(await stat(file)).isFile()) throw new ToolInputError(`${path} is not a file.`);
  return readFile(file);
}

async function writeText(ctx: ToolContext, path: string, text: string): Promise<void> {
  if (ctx.remote) return ctx.remote.write(remotePath(path), new TextEncoder().encode(text), ctx.signal);
  const file = resolveInWorkspace(ctx.workspaceDir, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text);
}

/** Files in a cloud sandbox matching `pattern`, found by walking its folders (#170). */
async function listRemoteFiles(
  remote: RunRemote,
  pattern: string,
  signal: AbortSignal,
): Promise<{ files: { path: string; size: number }[]; truncated: boolean }> {
  if (isAbsolute(pattern) || pattern.split(/[\\/]/).includes("..")) {
    throw new ToolInputError("pattern must stay inside the workspace.");
  }
  const files: { path: string; size: number }[] = [];
  let truncated = false;
  const walk = async (dir: string): Promise<void> => {
    for (const e of await remote.list(dir, signal)) {
      if (signal.aborted || truncated) return;
      const path = dir ? `${dir}/${e.name}` : e.name;
      if (e.kind === "dir") {
        if (!SKIP_DIRS.has(e.name)) await walk(path);
      } else if (matchesGlob(path, pattern)) {
        if (files.length >= MAX_LIST) truncated = true;
        else files.push({ path, size: e.size });
      }
    }
  };
  await walk("");
  return { files: files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)), truncated };
}

export const readFileTool: Tool = {
  spec: {
    name: "read_file",
    description: "Read a text file in your workspace. Optionally pass a 1-based line range.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path relative to your workspace" },
        start_line: { type: "integer", minimum: 1 },
        end_line: { type: "integer", minimum: 1 },
      },
      required: ["path"],
    },
  },
  approval: "none",
  summarize: (input, dir) => `Reading ${labelPath(dir, input.path)}`,
  async run(input, ctx) {
    if (ctx.remote) return readRemote(ctx.remote, input, ctx.signal);
    const file = resolveInWorkspace(ctx.workspaceDir, str(input, "path"));
    const info = await stat(file);
    if (!info.isFile()) return { ok: false, output: `${input.path} is not a file.` };
    const start = optInt(input, "start_line");
    const end = optInt(input, "end_line");
    if (!start && !end) {
      const text = (await readFile(file)).subarray(0, MAX_READ_BYTES).toString("utf8");
      const note =
        info.size > MAX_READ_BYTES
          ? `\n\n[File is ${info.size} bytes; only the first ${MAX_READ_BYTES} were read. Pass start_line and end_line to read further.]`
          : "";
      return { ok: true, output: text + note };
    }
    // A line range can be anywhere in the file, so read the whole file (up to a hard cap), then cut the range.
    if (info.size > MAX_RANGE_FILE_BYTES) {
      return { ok: false, output: `${input.path} is ${info.size} bytes, too large to read by line range.` };
    }
    const lines = (await readFile(file, "utf8")).split("\n");
    const text = lines.slice((start ?? 1) - 1, end ?? lines.length).join("\n");
    const note =
      text.length > MAX_READ_BYTES ? `\n\n[Range cut at ${MAX_READ_BYTES} characters. Ask for fewer lines.]` : "";
    return { ok: true, output: text.slice(0, MAX_READ_BYTES) + note };
  },
};

/** read_file in a cloud sandbox: the whole file comes over, then the same cuts as on the host. */
async function readRemote(remote: RunRemote, input: Record<string, unknown>, signal: AbortSignal) {
  const bytes = Buffer.from(await remote.read(remotePath(str(input, "path")), signal));
  const start = optInt(input, "start_line");
  const end = optInt(input, "end_line");
  if (!start && !end) {
    const note =
      bytes.length > MAX_READ_BYTES
        ? `\n\n[File is ${bytes.length} bytes; only the first ${MAX_READ_BYTES} were read. Pass start_line and end_line to read further.]`
        : "";
    return { ok: true, output: bytes.subarray(0, MAX_READ_BYTES).toString("utf8") + note };
  }
  const lines = bytes.toString("utf8").split("\n");
  const text = lines.slice((start ?? 1) - 1, end ?? lines.length).join("\n");
  const note =
    text.length > MAX_READ_BYTES ? `\n\n[Range cut at ${MAX_READ_BYTES} characters. Ask for fewer lines.]` : "";
  return { ok: true, output: text.slice(0, MAX_READ_BYTES) + note };
}

export const writeFileTool: Tool = {
  spec: {
    name: "write_file",
    description: "Create or overwrite a file in your workspace with the given content.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" }, content: { type: "string" } },
      required: ["path", "content"],
    },
  },
  approval: "ask",
  summarize: (input, dir) => `Writing ${labelPath(dir, input.path)}`,
  async run(input, ctx) {
    const path = str(input, "path");
    const content = input.content;
    if (typeof content !== "string") throw new ToolInputError(`"content" must be a string.`);
    await writeText(ctx, path, content);
    return { ok: true, output: `Wrote ${Buffer.byteLength(content)} bytes to ${input.path}.` };
  },
};

export const editFileTool: Tool = {
  spec: {
    name: "edit_file",
    description:
      "Replace one exact string in a file in your workspace. old_text must appear exactly once; include enough surrounding text to make it unique.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" }, old_text: { type: "string" }, new_text: { type: "string" } },
      required: ["path", "old_text", "new_text"],
    },
  },
  approval: "ask",
  summarize: (input, dir) => `Editing ${labelPath(dir, input.path)}`,
  async run(input, ctx) {
    const path = str(input, "path");
    const oldText = str(input, "old_text");
    const newText = input.new_text;
    if (typeof newText !== "string") throw new ToolInputError(`"new_text" must be a string.`);
    const text = (await readBytes(ctx, path)).toString("utf8");
    const first = text.indexOf(oldText);
    if (first < 0) return { ok: false, output: "old_text was not found in the file." };
    if (text.indexOf(oldText, first + oldText.length) >= 0) {
      return { ok: false, output: "old_text appears more than once. Include more surrounding text." };
    }
    await writeText(ctx, path, text.slice(0, first) + newText + text.slice(first + oldText.length));
    return { ok: true, output: `Edited ${input.path}.` };
  },
};

/**
 * Files under the workspace matching `pattern`, as sorted POSIX-style relative paths, up to MAX_LIST.
 * Every match is checked with resolveInWorkspace, so brace tricks like "{..,x}/*" and symlinks pointing out are
 * dropped, whatever the pattern text says.
 */
async function listWorkspaceFiles(
  workspaceDir: string,
  pattern: string,
  signal: AbortSignal,
): Promise<{ root: string; files: string[]; truncated: boolean }> {
  if (isAbsolute(pattern) || pattern.split(/[\\/]/).includes("..")) {
    throw new ToolInputError("pattern must stay inside the workspace.");
  }
  const root = realpathSync(workspaceDir);
  const files = new Set<string>();
  let truncated = false;
  const exclude = (name: string) => SKIP_DIRS.has(name.split(/[\\/]/).pop() ?? "");
  for await (const entry of glob(pattern, { cwd: root, exclude })) {
    if (signal.aborted) break;
    let full: string;
    try {
      full = resolveInWorkspace(root, entry);
    } catch {
      continue; // outside the workspace, or a link that can't be resolved: not listed
    }
    const info = await stat(full).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== "ENOENT") console.warn(`list_files: can't stat ${entry}`, err);
      return undefined;
    });
    if (!info?.isFile()) continue;
    // Report each file once, by its path inside the workspace, however the pattern reached it.
    const rel = toPosix(relative(root, full));
    if (files.has(rel)) continue;
    if (files.size >= MAX_LIST) {
      truncated = true;
      break;
    }
    files.add(rel);
  }
  return { root, files: [...files].sort(), truncated };
}

export const listFilesTool: Tool = {
  spec: {
    name: "list_files",
    description: 'List files in your workspace matching a glob pattern, such as "**/*.md". Defaults to all files.',
    inputSchema: { type: "object", properties: { pattern: { type: "string" } } },
  },
  approval: "none",
  summarize: (input) => `Listing ${short(input.pattern ?? "files")}`,
  async run(input, ctx) {
    const pattern = optStr(input, "pattern") ?? "**/*";
    const { files, truncated } = ctx.remote
      ? await listRemoteFiles(ctx.remote, pattern, ctx.signal).then((r) => ({
          files: r.files.map((f) => f.path),
          truncated: r.truncated,
        }))
      : await listWorkspaceFiles(ctx.workspaceDir, pattern, ctx.signal);
    if (!files.length) return { ok: true, output: "No files match." };
    const more = truncated ? `\n[Stopped at ${MAX_LIST} files.]` : "";
    return { ok: true, output: files.join("\n") + more };
  },
};

export const searchFilesTool: Tool = {
  spec: {
    name: "search_files",
    description:
      "Search file contents in your workspace with a regular expression. Optionally limit to files matching a glob.",
    inputSchema: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "JavaScript regular expression" },
        glob: { type: "string" },
      },
      required: ["pattern"],
    },
  },
  approval: "none",
  summarize: (input) => `Searching files for ${short(input.pattern)}`,
  async run(input, ctx) {
    let re: RegExp;
    try {
      re = new RegExp(str(input, "pattern"));
    } catch (err) {
      throw new ToolInputError(`Invalid regular expression: ${(err as Error).message}`);
    }
    const pattern = optStr(input, "glob") ?? "**/*";
    const remote = ctx.remote;
    const found = remote
      ? (await listRemoteFiles(remote, pattern, ctx.signal)).files
      : await listWorkspaceFiles(ctx.workspaceDir, pattern, ctx.signal).then(({ root, files }) =>
          Promise.all(files.map(async (path) => ({ path, size: (await stat(resolve(root, path))).size }))),
        );
    const matches: string[] = [];
    for (const { path: rel, size } of found) {
      if (ctx.signal.aborted || matches.length >= MAX_MATCHES) break;
      if (size > MAX_SEARCH_FILE_BYTES) continue;
      const text = (await readBytes(ctx, rel)).toString("utf8");
      if (text.includes("\u0000")) continue; // binary
      const lines = text.split("\n");
      for (let i = 0; i < lines.length && matches.length < MAX_MATCHES; i++) {
        if (re.test(lines[i] ?? "")) matches.push(`${rel}:${i + 1}: ${short(lines[i], 200)}`);
      }
    }
    if (!matches.length) return { ok: true, output: "No matches." };
    const more = matches.length >= MAX_MATCHES ? `\n[Stopped at ${MAX_MATCHES} matches.]` : "";
    return { ok: true, output: matches.join("\n") + more };
  },
};
