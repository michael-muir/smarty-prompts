// Token and cost usage over time (#21): sums the run entries of every bot into totals per day, per bot and per person
// (#401). Pure, so the Usage page's numbers are tested without a gateway.
import type { TranscriptEntry } from "./types.ts";

export interface UsageTotals {
  inputTokens: number;
  outputTokens: number;
  /** Only costs a provider reported; runs without one add nothing. */
  costUsd: number;
  /** Runs counted, with or without usage. */
  runs: number;
}

export interface UsageSummary {
  /** First and last day of the range, as local dates (YYYY-MM-DD). */
  from: string;
  to: string;
  /** Every day in the range, oldest first, including days with nothing. */
  days: (UsageTotals & { date: string })[];
  /** Bots with runs in the range, most tokens first. */
  bots: (UsageTotals & { botId: string })[];
  /** People with runs in the range, most tokens first (#401); empty without a team. */
  byPerson: (UsageTotals & { personId: string })[];
  total: UsageTotals;
  /** Whether any run in the range reported a cost (so "$0.00" means free, not unknown). */
  costReported: boolean;
}

export const USAGE_PERIODS = [7, 30, 90] as const;

const zero = (): UsageTotals => ({ inputTokens: 0, outputTokens: 0, costUsd: 0, runs: 0 });

/** A local date as YYYY-MM-DD. */
export function localDate(at: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())}`;
}

export interface UsageOptions {
  days: number;
  now: Date;
  /**
   * The team's owner (#401): runs with no person (from before teams, or not started by a message with an author)
   * are theirs, as other unowned records are. Undefined: no team, so there's no per-person rollup.
   */
  ownerId?: string;
  /** Count only this person's runs (#401): a member sees their own usage. */
  onlyPerson?: string;
}

/**
 * Totals for the last `days` days up to `now` (today included), from the run entries of every bot. Rolled-back runs
 * count: their tokens were spent all the same. A run is the person's who sent the message before it in its bot's
 * transcript, so `entries` keeps each bot's entries in order.
 */
export function summarizeUsage(entries: readonly TranscriptEntry[], opts: UsageOptions): UsageSummary {
  const dates: string[] = [];
  for (let i = opts.days - 1; i >= 0; i--) {
    dates.push(localDate(new Date(opts.now.getFullYear(), opts.now.getMonth(), opts.now.getDate() - i)));
  }
  const byDay = new Map(dates.map((d) => [d, zero()]));
  const byBot = new Map<string, UsageTotals>();
  const byPerson = new Map<string, UsageTotals>();
  const author = new Map<string, string | undefined>();
  const total = zero();
  let costReported = false;

  for (const e of entries) {
    const b = e.body;
    if (b.kind === "user_message") author.set(e.botId, b.authorId);
    if (b.kind !== "run" || b.state === "running") continue;
    const day = byDay.get(localDate(new Date(e.createdAt)));
    if (!day) continue;
    const personId = opts.ownerId === undefined ? undefined : (author.get(e.botId) ?? opts.ownerId);
    if (opts.onlyPerson !== undefined && personId !== opts.onlyPerson) continue;
    const bot = byBot.get(e.botId) ?? zero();
    byBot.set(e.botId, bot);
    const sums = [day, bot, total];
    if (personId !== undefined) {
      const person = byPerson.get(personId) ?? zero();
      byPerson.set(personId, person);
      sums.push(person);
    }
    for (const t of sums) {
      t.runs++;
      t.inputTokens += b.usage?.inputTokens ?? 0;
      t.outputTokens += b.usage?.outputTokens ?? 0;
      t.costUsd += b.costUsd ?? 0;
    }
    if (b.costUsd !== undefined) costReported = true;
  }

  const tokens = (t: UsageTotals) => t.inputTokens + t.outputTokens;
  return {
    from: dates[0] ?? localDate(opts.now),
    to: dates.at(-1) ?? localDate(opts.now),
    days: dates.map((date) => ({ date, ...(byDay.get(date) ?? zero()) })),
    bots: [...byBot.entries()]
      .map(([botId, t]) => ({ botId, ...t }))
      .sort((a, b) => tokens(b) - tokens(a) || b.runs - a.runs || a.botId.localeCompare(b.botId)),
    byPerson: [...byPerson.entries()]
      .map(([personId, t]) => ({ personId, ...t }))
      .sort((a, b) => tokens(b) - tokens(a) || b.runs - a.runs || a.personId.localeCompare(b.personId)),
    total,
    costReported,
  };
}
