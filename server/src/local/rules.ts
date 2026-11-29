// Standing rules for local actions (#31), the parts that need no Node: which kind an action is, whether a command
// fits a rule, what a card suggests for "Always allow", and how a rule reads in Settings. The renderer uses these.
import type { LocalAction, LocalKind, LocalRule } from "../types.ts";

/** The approval card's tool name for local actions; the app shows these cards with their own choices. */
export const LOCAL_TOOL = "your computer";

export function kindOf(action: LocalAction): LocalKind {
  return action.kind === "tool" ? action.name : action.kind;
}

/** The path on the user's computer an action touches; none for a command. */
export function pathOf(action: LocalAction): string | undefined {
  switch (action.kind) {
    case "exec":
      return undefined;
    case "upload":
    case "download":
      return action.path;
    case "tool":
      return action.input.path;
  }
}

/** A command fits `match` when it's the same, or when `match` ends in " *" and the command starts with the rest. */
export function commandFits(match: string, command: string): boolean {
  const c = command.trim();
  const m = match.trim();
  if (m.endsWith(" *")) {
    const prefix = m.slice(0, -2).trim();
    return c === prefix || c.startsWith(`${prefix} `);
  }
  return c === m;
}

/**
 * Shell syntax that chains, nests or redirects commands. A prefix rule ("git *") would let anything after it run too,
 * so a command with any of these is never allowed by a prefix: the user is asked.
 */
const CHAINING = /[;&|`\n\r<>]|\$\(/;

export function chains(command: string): boolean {
  return CHAINING.test(command);
}

/** Whether an allow rule covers a command: exactly, or by prefix when the command doesn't chain others. */
export function commandAllowed(match: string, command: string): boolean {
  if (match.trim().endsWith(" *") && chains(command)) return false;
  return commandFits(match, command);
}

/** Whether a never rule catches a command: the whole of it, or any part a chain would run. */
export function commandCaught(match: string, command: string): boolean {
  if (commandFits(match, command)) return true;
  return command.split(/[;&|\n\r]+|\$\(|`/).some((part) => commandFits(match, part.replace(/^[\s(]+/, "")));
}

const isUrl = (path: string) => /^https?:\/\//i.test(path);

/** An absolute path on the user's computer, from one the bot gave (relative ones start at `root`). */
export function absoluteOn(platform: string, root: string, path: string): string {
  const sep = platform === "win32" ? "\\" : "/";
  const p = path === "~" ? root : /^~[\\/]/.test(path) ? `${root}${sep}${path.slice(2)}` : path;
  if (platform === "win32") {
    if (/^([a-z]:[\\/]|\\\\)/i.test(p)) return p;
    // "\\folder" is on the home folder's drive, as the helper resolves it.
    if (/^[\\/]/.test(p)) return `${root.slice(0, 2)}${p}`;
  } else if (p.startsWith("/")) return p;
  return `${root.replace(/[\\/]+$/, "")}${sep}${p}`;
}

/** The folder a path is in. */
export function folderOf(path: string): string {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  if (cut < 0) return path;
  // A file at a drive's or the disk's root is in that root: "C:\\", "/".
  if (cut === 0 || (cut === 2 && path[1] === ":")) return path.slice(0, cut + 1);
  return path.slice(0, cut);
}

/**
 * The rule a card offers for "Always allow": a command's first word and " *", or the folder a file is in (a listed
 * folder itself). None for a URL to open: each site is asked about.
 */
export function suggestRule(
  botId: string,
  action: LocalAction,
  machine: { platform: string; localRoot: string },
): Omit<LocalRule, "id" | "createdAt"> | undefined {
  const kind = kindOf(action);
  if (action.kind === "exec") {
    const first = action.command.trim().split(/\s+/)[0] ?? "";
    // A chained command can't be remembered by its first word: that would allow whatever is chained after it.
    if (!first || chains(action.command)) return undefined;
    const match = action.command.trim() === first ? first : `${first} *`;
    return { botId, kind, match, decision: "allow" };
  }
  const path = pathOf(action) ?? "";
  if (isUrl(path)) return undefined;
  const absolute = absoluteOn(machine.platform, machine.localRoot, path);
  return { botId, kind, match: kind === "list" ? absolute : folderOf(absolute), decision: "allow" };
}

const KIND_LABELS: Record<LocalKind, string> = {
  exec: "Commands",
  upload: "Copying files to the bot",
  download: "Saving files from the bot",
  list: "Listing folders",
  open: "Opening files",
};

/** What a rule covers, in a few words: "Commands: git *", "Opening files in C:\Users\me\Projects". */
export function describeRule(rule: Pick<LocalRule, "kind" | "match">): string {
  const label = KIND_LABELS[rule.kind];
  if (!rule.match) return `${label}: anything`;
  return rule.kind === "exec" ? `${label}: ${rule.match}` : `${label} in ${rule.match}`;
}

/** A card's line for an action: what will happen, and where. */
export function describeAction(action: LocalAction, machineName: string): string {
  switch (action.kind) {
    case "exec":
      return action.cwd
        ? `Run on ${machineName} in ${action.cwd}: ${action.command}`
        : `Run on ${machineName}: ${action.command}`;
    case "upload":
      return `Copy ${action.path} from ${machineName} to the bot's ${action.to}`;
    case "download":
      return `Save the bot's ${action.from} to ${action.path} on ${machineName}`;
    case "tool":
      return action.name === "list"
        ? `List ${action.input.path} on ${machineName}`
        : `Open ${action.input.path} on ${machineName}`;
  }
}

/** Whether a value is a local action, as a card carries it: checked wherever one crosses a process boundary. */
export function isLocalAction(v: unknown): v is LocalAction {
  if (!v || typeof v !== "object") return false;
  const a = v as Record<string, unknown>;
  const str = (x: unknown) => typeof x === "string" && x !== "";
  switch (a.kind) {
    case "exec":
      return (
        str(a.command) &&
        (a.cwd === undefined || str(a.cwd)) &&
        (a.timeoutMs === undefined || typeof a.timeoutMs === "number")
      );
    case "upload":
      return str(a.path) && str(a.to);
    case "download":
      return str(a.from) && str(a.path);
    case "tool": {
      const input = a.input as { path?: unknown } | null;
      return (a.name === "list" || a.name === "open") && !!input && typeof input === "object" && str(input.path);
    }
    default:
      return false;
  }
}
