// What Settings › Connected apps shows and sends (#34): status lines, the custom app form, and its command line.
import type { CatalogEntry, NewConnector, PublicConnector, ToolPermission } from "../../../../../server/src/types.ts";

/** A connector's status in a few words. */
export function statusText(c: PublicConnector): string {
  if (!c.enabled) return "Turned off";
  switch (c.status) {
    case "ready":
      return `Ready · ${c.tools.length === 1 ? "1 tool" : `${c.tools.length} tools`}`;
    case "connecting":
      return "Connecting…";
    case "needs-sign-in":
      return "Sign in needed";
    case "error":
      return `Couldn't connect: ${c.error ?? "unknown error"}`;
    case "off":
      return c.transport.kind === "url" && !c.signedIn && c.catalogId
        ? "Sign in needed"
        : "Connects when a bot needs it";
  }
}

/** Whether the status is a problem the user should see first. */
export const needsAttention = (c: PublicConnector): boolean =>
  c.enabled && (c.status === "error" || c.status === "needs-sign-in");

/** The ⋯ menu's items for a connector, in order. */
export function menuFor(c: PublicConnector): ("refresh" | "sign-in" | "sign-out" | "off" | "on" | "remove")[] {
  const items: ("refresh" | "sign-in" | "sign-out" | "off" | "on" | "remove")[] = [];
  if (c.enabled) items.push("refresh");
  if (c.transport.kind === "url") items.push(c.signedIn ? "sign-out" : "sign-in");
  items.push(c.enabled ? "off" : "on", "remove");
  return items;
}

export const PERMISSION_CHOICES: readonly { value: ToolPermission; label: string }[] = [
  { value: "allow", label: "Allow" },
  { value: "ask", label: "Ask first" },
  { value: "block", label: "Block" },
];

/** The catalog with what's added already. */
export function catalogRows(
  catalog: readonly CatalogEntry[],
  connectors: readonly PublicConnector[],
): (CatalogEntry & { added: boolean })[] {
  return catalog.map((e) => ({ ...e, added: connectors.some((c) => c.catalogId === e.id) }));
}

/** Which bots: "All bots", one name, or "3 bots". */
export function botsText(bots: "all" | string[], names: ReadonlyMap<string, string>): string {
  if (bots === "all") return "All bots";
  if (bots.length === 0) return "No bots";
  if (bots.length === 1) return names.get(bots[0] ?? "") ?? "1 bot";
  return `${bots.length} bots`;
}

/**
 * A command line split into the command and its arguments, as a shell would: spaces separate, quotes ("…" or '…')
 * keep spaces, and a backslash inside double quotes keeps a quote. Undefined when a quote isn't closed.
 */
export function splitCommand(line: string): { command: string; args: string[] } | undefined {
  const words: string[] = [];
  let word = "";
  let inWord = false;
  let quote: '"' | "'" | undefined;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i] ?? "";
    if (quote) {
      if (ch === quote) quote = undefined;
      else if (ch === "\\" && quote === '"' && (line[i + 1] === '"' || line[i + 1] === "\\")) word += line[++i] ?? "";
      else word += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      inWord = true;
    } else if (/\s/.test(ch)) {
      if (inWord) words.push(word);
      word = "";
      inWord = false;
    } else {
      word += ch;
      inWord = true;
    }
  }
  if (quote) return undefined;
  if (inWord) words.push(word);
  const [command, ...args] = words;
  return command ? { command, args } : undefined;
}

/** The custom app dialog's fields. */
export interface CustomForm {
  name: string;
  kind: "command" | "url";
  commandLine: string;
  url: string;
  /** Environment variables (command) or headers (URL), as rows. */
  pairs: { name: string; value: string }[];
}

export const emptyCustom = (): CustomForm => ({ name: "", kind: "url", commandLine: "", url: "", pairs: [] });

/** What's wrong with the form, field by field. */
export function customProblems(f: CustomForm): { name?: string; target?: string; pairs?: string } {
  const out: { name?: string; target?: string; pairs?: string } = {};
  if (f.name.trim() === "") out.name = "Give the app a name.";
  if (f.kind === "command") {
    if (f.commandLine.trim() === "") out.target = "Give the command that starts its MCP server.";
    else if (!splitCommand(f.commandLine)) out.target = "A quote in the command isn't closed.";
  } else {
    let ok = false;
    try {
      const u = new URL(f.url.trim());
      ok = u.protocol === "https:" || (u.protocol === "http:" && ["127.0.0.1", "localhost"].includes(u.hostname));
    } catch {
      ok = false;
    }
    if (!ok) out.target = "Give its MCP URL, starting with https://.";
  }
  const named = f.pairs.filter((p) => p.name.trim() !== "" || p.value !== "");
  if (named.some((p) => p.name.trim() === "" || p.value === "")) out.pairs = "Give each one a name and a value.";
  else if (new Set(named.map((p) => p.name.trim())).size !== named.length) out.pairs = "Each name can be used once.";
  return out;
}

/** The new connector the form describes. */
export function customToNew(f: CustomForm): NewConnector {
  const pairs = Object.fromEntries(
    f.pairs.filter((p) => p.name.trim() !== "").map((p) => [p.name.trim(), p.value] as const),
  );
  const split = splitCommand(f.commandLine) ?? { command: f.commandLine.trim(), args: [] };
  return f.kind === "command"
    ? {
        name: f.name.trim(),
        transport: { kind: "command", command: split.command, args: split.args },
        ...(Object.keys(pairs).length ? { env: pairs } : {}),
      }
    : {
        name: f.name.trim(),
        transport: { kind: "url", url: f.url.trim() },
        ...(Object.keys(pairs).length ? { headers: pairs } : {}),
      };
}

/** How long Connected apps keeps checking a sign-in under way, and how often. */
export const SIGN_IN_WAIT_MS = 5 * 60_000;
export const SIGN_IN_POLL_MS = 2000;
