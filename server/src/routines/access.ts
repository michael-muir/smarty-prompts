// A run's view of its own bot's routines (#33), for the routine tools: answers in text for the model, each change after
// the user approves a card. No webhook URL or token ever goes into an answer.
import type { NewRoutine, Routine, RoutineAccess, RoutineChange, RoutineToolOpts } from "../types.ts";
import { describeSchedule, parseSchedule } from "./schedule.ts";
import { RoutineError, type RoutineStore } from "./store.ts";

const when = (ms: number) => new Date(ms).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });

/** One routine in words, as list_routines and the change tools say it. */
export function routineLine(r: Routine, nextRunAt: number | undefined): string {
  const parsed = r.schedule ? parseSchedule(r.schedule) : undefined;
  const schedule = parsed?.ok ? `${describeSchedule(parsed.schedule)} (cron ${parsed.schedule.text})` : "no schedule";
  const parts = [
    `- ${r.name} (id ${r.id}): ${schedule}`,
    r.paused ? "paused" : nextRunAt !== undefined ? `next run ${when(nextRunAt)}` : undefined,
    r.webhook ? "webhook on" : undefined,
    r.lastRun ? `last ran ${when(r.lastRun.at)} (${r.lastRun.trigger}${r.lastRun.late ? ", late" : ""})` : "never run",
  ];
  return `${parts.filter(Boolean).join("; ")}\n  Does: ${r.prompt}`;
}

const WEBHOOK_NOTE =
  "Its webhook is on. The user can copy its URL from the Routines section of your panel; it works only on this computer.";

const describeChange = (c: RoutineChange): string =>
  [
    c.name !== undefined ? `name "${c.name}"` : undefined,
    c.prompt !== undefined ? `task: ${clip(c.prompt)}` : undefined,
    c.schedule === null || c.schedule === ""
      ? "no schedule"
      : c.schedule !== undefined
        ? scheduleWords(c.schedule)
        : undefined,
    c.webhook !== undefined ? (c.webhook ? "webhook on" : "webhook off") : undefined,
    c.paused !== undefined ? (c.paused ? "paused" : "running again") : undefined,
  ]
    .filter(Boolean)
    .join(", ");

function scheduleWords(cron: string): string {
  const parsed = parseSchedule(cron);
  return parsed.ok ? describeSchedule(parsed.schedule) : cron;
}

function clip(text: string, max = 200): string {
  const s = text.replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

const denied = (decision: { allow: false; reason: string }) =>
  ({ ok: false, text: `The user said no: ${decision.reason} Nothing was changed.` }) as const;

export function routineAccess(store: RoutineStore, botId: string): RoutineAccess {
  const next = (r: Routine) => store.view(r).nextRunAt;
  return {
    list: () => {
      const mine = store.list(botId);
      if (mine.length === 0) return "You have no routines yet.";
      return mine.map((r) => routineLine(r, next(r))).join("\n");
    },

    create: async (input: NewRoutine, opts: RoutineToolOpts) => {
      // Checked before the card, so the user isn't asked about something that would be refused.
      const problem = check(() => {
        if (input.schedule) {
          const parsed = parseSchedule(input.schedule);
          if (!parsed.ok) throw new RoutineError(parsed.error);
        }
      });
      if (problem) return problem;
      const schedule = input.schedule ? scheduleWords(input.schedule) : "no schedule (webhook or Run now only)";
      const decision = await opts.requestApproval(
        {
          tool: "create_routine",
          summary: `Create the routine "${clip(input.name, 60)}"? ${schedule}${input.webhook ? ", with a webhook" : ""}: ${clip(input.prompt)}`,
          input: { ...input },
        },
        opts.signal,
      );
      if (!decision.allow) return denied(decision);
      return attempt(() => {
        const r = store.create(botId, input);
        return `Created.\n${routineLine(r, next(r))}${r.webhook ? `\n${WEBHOOK_NOTE}` : ""}`;
      });
    },

    update: async (ref: string, change: RoutineChange, opts: RoutineToolOpts) => {
      const r = store.find(botId, ref);
      if (!r) return { ok: false, text: notFound(ref, store.list(botId)) };
      const what = describeChange(change);
      if (what === "")
        return { ok: false, text: "Nothing to change: give a name, prompt, schedule, webhook or paused." };
      if (typeof change.schedule === "string" && change.schedule.trim() !== "") {
        const parsed = parseSchedule(change.schedule);
        if (!parsed.ok) return { ok: false, text: `Error: ${parsed.error}` };
      }
      const decision = await opts.requestApproval(
        {
          tool: "update_routine",
          summary: `Change the routine "${r.name}"? ${what}`,
          input: { routine: r.id, ...change },
        },
        opts.signal,
      );
      if (!decision.allow) return denied(decision);
      return attempt(() => {
        const updated = store.update(r.id, change);
        const note = updated.webhook && !r.webhook ? `\n${WEBHOOK_NOTE}` : "";
        return `Changed.\n${routineLine(updated, next(updated))}${note}`;
      });
    },

    remove: async (ref: string, opts: RoutineToolOpts) => {
      const r = store.find(botId, ref);
      if (!r) return { ok: false, text: notFound(ref, store.list(botId)) };
      const decision = await opts.requestApproval(
        { tool: "delete_routine", summary: `Delete the routine "${r.name}"?`, input: { routine: r.id } },
        opts.signal,
      );
      if (!decision.allow) return denied(decision);
      return attempt(() => {
        store.remove(r.id);
        return `Deleted the routine "${r.name}".`;
      });
    },
  };
}

function notFound(ref: string, mine: Routine[]): string {
  const names = mine.map((r) => `"${r.name}"`).join(", ");
  return `You have no routine called "${clip(ref, 60)}".${names ? ` Yours: ${names}.` : " You have none yet."}`;
}

function check(fn: () => void): { ok: false; text: string } | undefined {
  try {
    fn();
    return undefined;
  } catch (err) {
    if (err instanceof RoutineError) return { ok: false, text: `Error: ${err.message}` };
    throw err;
  }
}

function attempt(fn: () => string): { ok: boolean; text: string } {
  try {
    return { ok: true, text: fn() };
  } catch (err) {
    if (err instanceof RoutineError) return { ok: false, text: `Error: ${err.message}` };
    console.error("A routine change failed:", err);
    return { ok: false, text: `Error: ${err instanceof Error ? err.message : String(err)}` };
  }
}
