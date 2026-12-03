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

/** The viewer frame's sandbox: scripts run, but with an opaque origin (never allow-same-origin), no forms, no popups. */
export const VIEWER_SANDBOX = "allow-scripts";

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

/** What the viewer's Sharing panel shows for an item (issue 274). */
export interface SharingState {
  /** Only pages and apps run, so only they get the internet switch. */
  canUseNetwork: boolean;
  network: boolean;
  publicLink: boolean;
  /** Said when the bot changed the item after the person allowed it, which turned the switches off. */
  changedNote?: string;
  /** Said when a public link can't reach anyone else yet. */
  reachNote?: string;
}

export const UNREACHABLE_NOTE =
  "Only people who can reach this gateway can open a public link. Right now that's this computer.";

export const CHANGED_NOTE = "Changed since you allowed it. Turn the switches on again to allow this version.";

/** The Sharing panel's switches for `item`; `reachable` is whether the gateway has a public address. */
export function sharingState(item: LibraryItem, reachable: boolean | undefined): SharingState {
  return {
    canUseNetwork: item.kind === "page" || item.kind === "app",
    network: item.network !== undefined,
    publicLink: item.publicLink !== undefined,
    ...(item.sharingReset ? { changedNote: CHANGED_NOTE } : {}),
    ...(reachable === false ? { reachNote: UNREACHABLE_NOTE } : {}),
  };
}
