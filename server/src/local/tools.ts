// The bot's tools for the user's own computer (#112), defined once: what each is called, what it tells the model,
// its inputs, the local action it asks for, and how the result reads. The built-in loop, Claude's MCP server, Codex's
// dynamic tools and Cursor's MCP server (#114) wrap these. Each goes through LocalGate, so the user's rules or an
// approval card decide; the tools never ask themselves.
import type { LocalAccess, LocalAction, LocalMachine, LocalResult, RunCallbacks } from "../types.ts";

export interface LocalParam {
  type: "string" | "integer" | "boolean";
  description: string;
  required?: boolean;
  minimum?: number;
  maximum?: number;
}

export interface LocalToolDef {
  name: string;
  /** Names the computer when it's known; Codex fixes its tools when a thread starts, maybe before it's connected. */
  description(machine: LocalMachine | undefined): string;
  params: Record<string, LocalParam>;
  /** The action for these inputs, or why they don't make one. */
  action(input: Record<string, unknown>): LocalAction | string;
  /** A few words for the status row. */
  summary(input: Record<string, unknown>): string;
}

const str = (v: unknown) => (typeof v === "string" && v.trim() !== "" ? v : undefined);
const where = (m: LocalMachine | undefined) =>
  m
    ? `the user's computer "${m.name}" (${osName(m.platform)}, ${m.shell}; home folder ${m.localRoot})`
    : "the user's own computer (when it's connected to SmartyPrompts)";
/** A status row stays one short line, whatever the bot sends. */
const clip = (v: unknown, max = 80) => {
  const s = String(v ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};
const ASKS = "The user's rules decide, or the user is asked; if they refuse, don't try again another way.";

function osName(platform: string): string {
  return { win32: "Windows", darwin: "macOS", linux: "Linux" }[platform] ?? platform;
}

export const LOCAL_TOOLS: readonly LocalToolDef[] = [
  {
    name: "computer_run",
    description: (m) =>
      `Run a ${m?.shell ?? "shell"} command on ${where(m)}, not in your own workspace. Use it only when the user ` +
      `wants something done on their computer. Paths not absolute start at the home folder. ${ASKS} Run one ` +
      "command at a time: chained commands always need the user's approval.",
    params: {
      command: { type: "string", description: `The ${"command"} to run.`, required: true },
      cwd: { type: "string", description: "The folder to run it in (default: the home folder)." },
      timeout_seconds: {
        type: "integer",
        description: "How long it may take (default 120).",
        minimum: 1,
        maximum: 1800,
      },
    },
    action: (i) => {
      const command = str(i.command);
      if (!command) return "command is required.";
      const cwd = str(i.cwd);
      const t = i.timeout_seconds;
      if (t !== undefined && (typeof t !== "number" || !Number.isInteger(t) || t < 1 || t > 1800)) {
        return "timeout_seconds must be a whole number from 1 to 1800.";
      }
      return {
        kind: "exec",
        command,
        ...(cwd ? { cwd } : {}),
        ...(typeof t === "number" ? { timeoutMs: t * 1000 } : {}),
      };
    },
    summary: (i) => `Running on your computer: ${clip(i.command)}`,
  },
  {
    name: "computer_copy_to_workspace",
    description: (m) =>
      `Copy a file from ${where(m)} into your workspace, to work on it there. ${ASKS} At most 100 MB.`,
    params: {
      path: { type: "string", description: "The file on the user's computer.", required: true },
      to: { type: "string", description: "Where to put it, relative to your workspace.", required: true },
    },
    action: (i) => {
      const path = str(i.path);
      const to = str(i.to);
      return path && to ? { kind: "upload", path, to } : "path and to are required.";
    },
    summary: (i) => `Copying ${clip(i.path)} from your computer`,
  },
  {
    name: "computer_save_from_workspace",
    description: (m) =>
      `Save a file from your workspace onto ${where(m)}. It replaces a file already there. ${ASKS} At most 100 MB.`,
    params: {
      from: { type: "string", description: "The file in your workspace, relative to it.", required: true },
      path: { type: "string", description: "Where to save it on the user's computer.", required: true },
    },
    action: (i) => {
      const from = str(i.from);
      const path = str(i.path);
      return from && path ? { kind: "download", from, path } : "from and path are required.";
    },
    summary: (i) => `Saving ${clip(i.from)} to your computer`,
  },
  {
    name: "computer_list",
    description: (m) => `List a folder on ${where(m)}: names, types, sizes. ${ASKS}`,
    params: { path: { type: "string", description: "The folder (default: the home folder).", required: false } },
    action: (i) => ({ kind: "tool", name: "list", input: { path: str(i.path) ?? "~" } }),
    summary: (i) => `Listing ${i.path === undefined ? "your home folder" : clip(i.path)} on your computer`,
  },
  {
    name: "computer_open",
    description: (m) =>
      `Open a file, folder or http(s) link on ${where(m)} with its default app, for the user to see. ${ASKS}`,
    params: { path: { type: "string", description: "The file, folder or link.", required: true } },
    action: (i) => {
      const path = str(i.path);
      return path ? { kind: "tool", name: "open", input: { path } } : "path is required.";
    },
    summary: (i) => `Opening ${clip(i.path)} on your computer`,
  },
];

/** A JSON schema for a tool's inputs, for model APIs. */
export function inputSchema(def: Pick<LocalToolDef, "params">): Record<string, unknown> {
  const properties = Object.fromEntries(
    Object.entries(def.params).map(([k, p]) => [
      k,
      {
        type: p.type,
        description: p.description,
        ...(p.minimum !== undefined ? { minimum: p.minimum } : {}),
        ...(p.maximum !== undefined ? { maximum: p.maximum } : {}),
      },
    ]),
  );
  const required = Object.entries(def.params).flatMap(([k, p]) => (p.required ? [k] : []));
  return { type: "object", properties, required, additionalProperties: false };
}

/** What the model reads back. */
export function describeResult(action: LocalAction, r: LocalResult): { ok: boolean; text: string } {
  if (!r.ok) return { ok: false, text: r.refused ? `Not allowed: ${r.message}` : r.message };
  switch (action.kind) {
    case "exec":
      return { ok: r.exitCode === 0, text: `Exit code ${r.exitCode ?? "unknown"}\n${r.output ?? ""}`.trimEnd() };
    case "upload":
      return { ok: true, text: `Copied ${r.bytes ?? 0} bytes to ${action.to} in your workspace.` };
    case "download":
      return { ok: true, text: `Saved ${r.bytes ?? 0} bytes to ${action.path} on the user's computer.` };
    case "tool":
      if (action.name === "open") return { ok: true, text: `Opened ${action.input.path}.` };
      return { ok: true, text: listing(r.result) };
  }
}

type Entry = { name: string; type: string; size?: number };

function isEntry(e: unknown): e is Entry {
  const x = e as Partial<Entry> | null;
  return (
    !!x &&
    typeof x.name === "string" &&
    typeof x.type === "string" &&
    (x.size === undefined || typeof x.size === "number")
  );
}

function listing(result: unknown): string {
  const r = (result ?? {}) as { path?: unknown; entries?: unknown; truncated?: unknown };
  if (!Array.isArray(r.entries) || !r.entries.every(isEntry)) {
    return "The user's computer sent a listing this app can't read.";
  }
  const entries: Entry[] = r.entries;
  const path = typeof r.path === "string" ? r.path : undefined;
  if (!entries.length) return `${path ?? "The folder"} is empty.`;
  const lines = entries.map(
    (e) => `${e.type === "folder" ? `${e.name}/` : e.name}${e.size !== undefined ? `  ${e.size} B` : ""}`,
  );
  return [`${path ?? ""}:`, ...lines, ...(r.truncated === true ? ["(more not shown)"] : [])].join("\n");
}

/** The name the MCP server for these tools goes by where an agent CLI loads it (Cursor, #114). */
export const LOCAL_SERVER = "smartyprompts";

export const localToolNamed = (name: string): LocalToolDef | undefined => LOCAL_TOOLS.find((d) => d.name === name);

/**
 * One call of a tool, start to finish, for the providers that host the tools themselves (Claude, Codex, Cursor):
 * its inputs checked, the action through the gate, and what the model reads back. Never throws: a failure is the
 * tool's result, which the model can tell the user about.
 */
export async function callLocalTool(
  def: LocalToolDef,
  args: Record<string, unknown>,
  local: LocalAccess | undefined,
  requestApproval: RunCallbacks["requestApproval"],
  signal: AbortSignal,
): Promise<{ ok: boolean; text: string }> {
  if (!local) return { ok: false, text: NOT_CONNECTED };
  const action = def.action(args);
  if (typeof action === "string") return { ok: false, text: `Invalid input: ${action}` };
  try {
    return describeResult(action, await local.act(action, { signal, requestApproval }));
  } catch (err) {
    console.error(`${def.name} failed`, err);
    return { ok: false, text: `Error: ${err instanceof Error ? err.message : String(err)}` };
  }
}

export const NOT_CONNECTED =
  "The user's computer isn't connected to SmartyPrompts right now. Tell the user; they can connect it in Settings.";
