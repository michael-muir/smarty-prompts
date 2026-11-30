// What connectors' tools look like to a run (#34): the catalog, their names, their results as text, and the card.
import type { CatalogEntry } from "../types.ts";

/** Hosted MCP servers that sign in by themselves (dynamic client registration), checked 2026-11-30. */
export const CATALOG: readonly CatalogEntry[] = [
  { id: "linear", name: "Linear", url: "https://mcp.linear.app/mcp", description: "Issues, projects and cycles" },
  { id: "notion", name: "Notion", url: "https://mcp.notion.com/mcp", description: "Pages, databases and search" },
  { id: "sentry", name: "Sentry", url: "https://mcp.sentry.dev/mcp", description: "Errors, issues and releases" },
  {
    id: "atlassian",
    name: "Atlassian",
    url: "https://mcp.atlassian.com/v1/mcp",
    description: "Jira issues and Confluence pages",
  },
  { id: "stripe", name: "Stripe", url: "https://mcp.stripe.com", description: "Customers, payments and invoices" },
  { id: "vercel", name: "Vercel", url: "https://mcp.vercel.com", description: "Projects, deployments and logs" },
  { id: "supabase", name: "Supabase", url: "https://mcp.supabase.com/mcp", description: "Databases and projects" },
  {
    id: "huggingface",
    name: "Hugging Face",
    url: "https://huggingface.co/mcp",
    description: "Models, datasets and Spaces",
  },
  { id: "canva", name: "Canva", url: "https://mcp.canva.com/mcp", description: "Designs and brand assets" },
  { id: "monday", name: "Monday.com", url: "https://mcp.monday.com/mcp", description: "Boards, items and updates" },
];

export const catalogEntry = (id: string): CatalogEntry | undefined => CATALOG.find((c) => c.id === id);

/**
 * The longest name a connector tool gets: the AIs take 64 characters, and Claude sees ours as
 * "mcp__smarty__<name>" (13 more).
 */
const MAX_TOOL_NAME = 64 - "mcp__smarty__".length;

/** A connector's name as the first part of its tools' names: lower case, a-z 0-9 _. */
export function slugOf(name: string): string {
  const slug = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return (slug || "app").slice(0, 24);
}

/** Each connector's slug, distinct: a second "linear" becomes "linear2". In the order given (oldest first). */
export function slugs(connectors: readonly { id: string; name: string }[]): Map<string, string> {
  const out = new Map<string, string>();
  const taken = new Set<string>();
  for (const c of connectors) {
    const base = slugOf(c.name);
    let slug = base;
    for (let n = 2; taken.has(slug); n++) slug = `${base}${n}`;
    taken.add(slug);
    out.set(c.id, slug);
  }
  return out;
}

/** A tool's name in runs: `<slug>__<tool>`, safe characters only, MAX_TOOL_NAME at most. */
export function runToolName(slug: string, tool: string): string {
  const safe = tool.replace(/[^A-Za-z0-9_-]/g, "_");
  return `${slug}__${safe}`.slice(0, MAX_TOOL_NAME);
}

/** The most of a tool's result a run gets. */
export const MAX_RESULT = 50_000;

/** A tools/call result as text for the model: text joined, other content named, cut to MAX_RESULT. */
export function resultText(result: unknown): { ok: boolean; text: string } {
  const r = (typeof result === "object" && result !== null ? result : {}) as Record<string, unknown>;
  const parts: string[] = [];
  for (const item of Array.isArray(r.content) ? r.content : []) {
    if (typeof item !== "object" || item === null) continue;
    const c = item as Record<string, unknown>;
    if (c.type === "text" && typeof c.text === "string") parts.push(c.text);
    else if (c.type === "image") parts.push("[image]");
    else if (c.type === "audio") parts.push("[audio]");
    else if (c.type === "resource_link" && typeof c.uri === "string") parts.push(`[resource ${c.uri}]`);
    else if (c.type === "resource") {
      const res = (c.resource ?? {}) as Record<string, unknown>;
      parts.push(typeof res.text === "string" ? res.text : `[resource ${String(res.uri ?? "")}]`);
    }
  }
  if (parts.length === 0 && r.structuredContent !== undefined) parts.push(JSON.stringify(r.structuredContent));
  let text = parts.join("\n").trim() || "(no output)";
  if (text.length > MAX_RESULT) text = `${text.slice(0, MAX_RESULT)}\n… (cut: the result was longer)`;
  return { ok: r.isError !== true, text };
}

/** A tool call's arguments for its card: compact JSON, cut to 300 characters. */
export function argsSummary(args: Record<string, unknown>): string {
  const json = JSON.stringify(args);
  if (json === undefined || json === "{}") return "(no arguments)";
  return json.length > 300 ? `${json.slice(0, 299)}…` : json;
}
