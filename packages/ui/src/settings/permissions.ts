// Settings › Permissions and Settings › Computer's "Your computer" (issue 31), the parts apart from React: how a
// standing rule reads, the two lists, and the computer's connection line.
import { describeRule } from "../../../../../server/src/local/rules.ts";
import type { LocalExecution, LocalGrants, LocalStatus } from "../../../../../server/src/types.ts";

export interface RuleRow {
  id: string;
  /** The bot's name, or "Every bot". */
  who: string;
  /** What it covers: "Commands: git *". */
  what: string;
  /** When it was made, for the row's description. */
  made: string;
}

/** The rules as the page lists them: allowed first, then never; newest first in each. */
export function ruleLists(grants: LocalGrants, botNames: ReadonlyMap<string, string>, locale?: string) {
  const row = (r: LocalGrants["rules"][number]): RuleRow => ({
    id: r.id,
    who: r.botId === "*" ? "Every bot" : (botNames.get(r.botId) ?? "A removed bot"),
    what: describeRule(r),
    made: madeOn(r.createdAt, locale),
  });
  const newest = [...grants.rules].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return {
    allow: newest.filter((r) => r.decision === "allow").map(row),
    never: newest.filter((r) => r.decision === "refused").map(row),
  };
}

function madeOn(iso: string, locale?: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Added earlier";
  return `Added ${d.toLocaleDateString(locale, { year: "numeric", month: "short", day: "numeric" })}`;
}

export const EMPTY_RULES = "Nothing yet. When you choose Always allow on a card, it's listed here.";
export const EMPTY_NEVER = "Nothing is set to never be allowed.";

export const EXECUTION_OPTIONS: readonly { value: LocalExecution; label: string }[] = [
  { value: "ask", label: "Ask every time" },
  { value: "off", label: "Off" },
];

export const EXECUTION_DESCRIPTION =
  "Let bots open files and run tasks on your computer. You approve each one, unless you've allowed it before.";

/** The "This computer" row's value. */
export function connectionLabel(status: LocalStatus | "loading" | "unknown"): string {
  if (status === "loading") return "Checking…";
  if (status === "unknown" || !status.online || !status.machine) return "Not connected";
  return `${status.machine.name} · Online now`;
}
