// One catalog of connected apps across sources (#173, #291): each app marked by where it comes from, the same app
// from several sources merged into one entry, and a category to filter by. A source that is off lists nothing; one
// that fails is logged and left out, so one service down never empties the list.
import type { CatalogApp, CatalogQuery, IntegrationProvider, IntegrationProviderId } from "./types.ts";

/** The categories the catalog filters by; every source's own categories map onto these. */
export const CATEGORIES = [
  "Productivity",
  "Communication",
  "Developer tools",
  "Design",
  "Data",
  "Finance",
  "Sales and support",
  "Other",
] as const;
export type Category = (typeof CATEGORIES)[number];

const CATEGORY_WORDS: [RegExp, Category][] = [
  [/mail|messag|chat|communicat|social|phone|sms|video|meeting/i, "Communication"],
  [/develop|code|devops|engineer|monitor|cloud|hosting|it\b|security|ai|machine/i, "Developer tools"],
  [/design|image|media|photo|creative/i, "Design"],
  [/data|database|analytic|spreadsheet|storage|bi\b/i, "Data"],
  [/financ|payment|accounting|invoice|commerce|bank/i, "Finance"],
  [/sales|crm|market|support|customer|help ?desk|ads/i, "Sales and support"],
  [/product|project|task|note|document|calendar|file|office|collab|schedul/i, "Productivity"],
];

/** A source's category name as one of ours; Other when nothing fits. */
export function categoryOf(raw: string | undefined): Category {
  const known = CATEGORIES.find((c) => c.toLowerCase() === (raw ?? "").toLowerCase());
  if (known) return known;
  for (const [re, c] of CATEGORY_WORDS) if (raw && re.test(raw)) return c;
  return "Other";
}

/** Where one listed app can be connected from. */
export interface CatalogOffer {
  source: IntegrationProviderId;
  /** The app's id in that source. */
  id: string;
}

/** One app in the merged list. */
export interface CatalogListing {
  /** The app's key across sources, from its name. */
  key: string;
  name: string;
  description: string;
  category: Category;
  /** In order of preference: built-in and first-party before the optional catalogs. */
  offers: CatalogOffer[];
}

const PREFERENCE: IntegrationProviderId[] = ["builtin", "google", "microsoft", "mcp", "composio", "pipedream"];
const rank = (s: IntegrationProviderId) => {
  const i = PREFERENCE.indexOf(s);
  return i < 0 ? PREFERENCE.length : i;
};

/** The same app's key in every source: its name, lower case, letters and digits only ("Monday.com" → "monday"). */
export function appKey(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/\.(com|io|so|app|dev)\b/g, "")
      .replace(/[^a-z0-9]+/g, "") || name
  );
}

/** Apps from every source as one list: one entry per app, its sources as offers, sorted by name. */
export function mergeCatalog(apps: readonly CatalogApp[]): CatalogListing[] {
  const byKey = new Map<string, { apps: CatalogApp[] }>();
  for (const a of apps) {
    const key = appKey(a.name);
    const entry = byKey.get(key) ?? { apps: [] };
    if (!entry.apps.some((x) => x.source === a.source && x.id === a.id)) entry.apps.push(a);
    byKey.set(key, entry);
  }
  const out: CatalogListing[] = [];
  for (const [key, { apps: same }] of byKey) {
    const sorted = [...same].sort((a, b) => rank(a.source) - rank(b.source));
    const first = sorted[0];
    if (!first) continue;
    const categorised = sorted.find((a) => a.category && categoryOf(a.category) !== "Other");
    out.push({
      key,
      name: first.name,
      description: sorted.find((a) => a.description)?.description ?? "",
      category: categoryOf(categorised?.category ?? first.category),
      offers: sorted.map((a) => ({ source: a.source, id: a.id })),
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export async function allApps(
  providers: readonly IntegrationProvider[],
  query: CatalogQuery,
  signal: AbortSignal,
): Promise<CatalogApp[]> {
  const lists = await Promise.all(
    providers.map(async (p) => {
      if (!p.catalog) return [];
      try {
        return await p.catalog(query, signal);
      } catch (err) {
        if (signal.aborted) throw err;
        console.warn(`the ${p.id} catalog couldn't be listed`, err instanceof Error ? err.message : err);
        return [];
      }
    }),
  );
  const builtin = lists.flat().filter((a) => a.source === "builtin");
  const others = lists
    .flat()
    .filter((a) => a.source !== "builtin")
    .sort((a, b) => a.name.localeCompare(b.name) || a.source.localeCompare(b.source));
  return [...builtin, ...others];
}
