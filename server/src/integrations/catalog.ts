// One catalog of connected apps across sources (#173): each app marked by where it comes from. A source that is off
// lists nothing; one that fails is logged and left out, so one service down never empties the list.
import type { CatalogApp, CatalogQuery, IntegrationProvider } from "./types.ts";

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
