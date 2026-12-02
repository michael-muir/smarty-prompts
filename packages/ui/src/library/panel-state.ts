// What the bot panel's Activity and Library tabs show (issue 263), as pure functions the tests can reach.
import type { BotTask, LibraryItem, TranscriptEntry } from "../../../contracts/src/index.ts";

export const PANEL_TABS = ["activity", "library"] as const;
export type PanelTab = (typeof PANEL_TABS)[number];

/** The tab a key moves to from `current`, or undefined when the key isn't one the tab bar uses. */
export function tabForKey(key: string, current: PanelTab): PanelTab | undefined {
  const i = PANEL_TABS.indexOf(current);
  const last = PANEL_TABS.length - 1;
  const to =
    key === "ArrowRight" ? (i + 1) % PANEL_TABS.length : key === "ArrowLeft" ? (i + last) % PANEL_TABS.length : -1;
  if (key === "Home") return PANEL_TABS[0];
  if (key === "End") return PANEL_TABS[last];
  return to >= 0 ? PANEL_TABS[to] : undefined;
}

/** How many finished tasks stay in view under the open ones. */
export const DONE_SHOWN = 3;

/** Open tasks (oldest first, in the order the bot planned them), then the latest few finished. */
export function splitTasks(tasks: readonly BotTask[]): { open: BotTask[]; done: BotTask[] } {
  const open = tasks.filter((t) => t.state === "open").sort((a, b) => a.createdAt - b.createdAt);
  const done = tasks
    .filter((t) => t.state === "done")
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, DONE_SHOWN);
  return { open, done };
}

export interface HelperRow {
  id: string;
  goal: string;
  state: "finished" | "failed" | "interrupted";
}

/** The latest helpers (subagents, issue 260) from the bot's chat, newest first. */
export function helpersFrom(entries: readonly TranscriptEntry[], max = 5): HelperRow[] {
  const out: HelperRow[] = [];
  for (let i = entries.length - 1; i >= 0 && out.length < max; i--) {
    const e = entries[i];
    if (e?.body.kind === "subagent_result") out.push({ id: e.id, goal: e.body.goal, state: e.body.state });
  }
  return out;
}

/** Pinned first, then the newest: the gateway's order, kept after a pin changes here. */
export function sortLibrary(items: readonly LibraryItem[]): LibraryItem[] {
  return [...items].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
}

/**
 * The CSP put first in a page shown in the viewer's frame: no network, inline styles and data images only. The frame
 * is also sandboxed without allow-same-origin, so the page can't reach the app.
 */
export const VIEWER_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; " +
  "font-src data:; media-src data: blob:; form-action 'none'; base-uri 'none'";

/** The page for the frame's srcdoc, with the CSP first (after a doctype, so the page keeps its mode). */
export function pageSrcdoc(html: string): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${VIEWER_CSP}">`;
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  return doctype ? `${doctype[0]}${meta}${html.slice(doctype[0].length)}` : `${meta}${html}`;
}

/** A share link the gateway gave as a path, made absolute on the gateway's address. */
export function absoluteLink(url: string, gatewayUrl: string | undefined): string {
  if (/^https?:\/\//i.test(url) || !gatewayUrl) return url;
  try {
    return new URL(url, gatewayUrl).toString();
  } catch {
    return url;
  }
}

/** "Page", "Doc", "File" or "App", for a row's subtitle. */
export const KIND_LABEL: Readonly<Record<LibraryItem["kind"], string>> = {
  page: "Page",
  doc: "Doc",
  file: "File",
  app: "App",
};
