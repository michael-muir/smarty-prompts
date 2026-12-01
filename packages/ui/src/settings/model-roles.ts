// Model roles in Settings (issue 165 UI): the editor's rows as plain data, and turning them into what the gateway takes.
// Pure, so it's tested without a page.
import type { ModelRef, ModelRoles, ProviderId, ProviderSummary } from "../../../contracts/src/index.ts";

export const THINKING_LEVELS = [
  { value: "", label: "Thinking: default" },
  { value: "off", label: "Thinking: off" },
  { value: "low", label: "Thinking: low" },
  { value: "medium", label: "Thinking: medium" },
  { value: "high", label: "Thinking: high" },
] as const;

export type Thinking = NonNullable<ModelRef["thinking"]>;

/** Providers a role can use: ones that run without a key, or have one. */
export function roleProviders(providers: readonly ProviderSummary[]): ProviderSummary[] {
  return providers.filter((p) => !p.needsKey || p.configured);
}

/** A new row: the first usable provider, its default model. */
export function newRef(providers: readonly ProviderSummary[]): ModelRef | undefined {
  const first = roleProviders(providers)[0];
  return first ? { provider: first.id, model: "" } : undefined;
}

export function moveRef(list: readonly ModelRef[], at: number, by: -1 | 1): ModelRef[] {
  const to = at + by;
  if (at < 0 || at >= list.length || to < 0 || to >= list.length) return [...list];
  const next = [...list];
  const [item] = next.splice(at, 1);
  if (item) next.splice(to, 0, item);
  return next;
}

export function removeRef(list: readonly ModelRef[], at: number): ModelRef[] {
  return list.filter((_, i) => i !== at);
}

export function changeRef(
  list: readonly ModelRef[],
  at: number,
  change: { provider?: ProviderId; model?: string; thinking?: Thinking | "" },
): ModelRef[] {
  return list.map((ref, i) => {
    if (i !== at) return ref;
    // A new provider starts on its own default model.
    const next: ModelRef = {
      provider: change.provider ?? ref.provider,
      model: change.provider && change.provider !== ref.provider ? "" : (change.model ?? ref.model).trim(),
    };
    const thinking = change.thinking === undefined ? ref.thinking : change.thinking || undefined;
    return thinking ? { ...next, thinking } : next;
  });
}

/** The roles as the gateway stores them: empty lists left out. */
export function toRoles(r: { main: readonly ModelRef[]; approval?: ModelRef; computerUse: readonly ModelRef[] }) {
  const out: Partial<ModelRoles> = {};
  if (r.main.length) out.main = [...r.main];
  if (r.approval) out.approval = r.approval;
  if (r.computerUse.length) out.computerUse = [...r.computerUse];
  return out;
}

export function refLabel(ref: ModelRef, providers: readonly ProviderSummary[]): string {
  const label = providers.find((p) => p.id === ref.provider)?.label ?? ref.provider;
  return `${label} · ${ref.model || "default model"}`;
}

/** One line for the bot panel: whose roles, and the main model. */
export function rolesSummary(roles: Partial<ModelRoles> | undefined, providers: readonly ProviderSummary[]): string {
  const first = roles?.main?.[0];
  if (!first) return "The account's roles";
  const more = (roles?.main?.length ?? 1) - 1;
  return `${refLabel(first, providers)}${more ? `, then ${more} more` : ""}`;
}
