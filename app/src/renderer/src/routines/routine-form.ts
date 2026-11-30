// What the routine screens show and send (#33): the editor's form, list lines, message labels and approval cards.
import {
  cronToPreset,
  describeSchedule,
  nextRun,
  type Preset,
  parseSchedule,
  presetToCron,
} from "../../../../../server/src/routines/schedule.ts";
import type {
  EntryBody,
  NewRoutine,
  PublicRoutine,
  RoutineChange,
  RoutineMark,
} from "../../../../../server/src/types.ts";

export type ScheduleKind = Preset["kind"];

export const SCHEDULE_CHOICES: readonly { value: ScheduleKind; label: string }[] = [
  { value: "none", label: "Not scheduled" },
  { value: "hourly", label: "Every hour" },
  { value: "daily", label: "Every day" },
  { value: "weekdays", label: "Weekdays" },
  { value: "weekly", label: "Every week" },
  { value: "monthly", label: "Every month" },
  { value: "custom", label: "Custom (cron)" },
];

export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const SHORT_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The editor's fields, as typed. Every schedule field is kept, so switching kinds back and forth loses nothing. */
export interface RoutineForm {
  name: string;
  prompt: string;
  kind: ScheduleKind;
  /** "HH:MM", for daily, weekdays, weekly and monthly. */
  time: string;
  /** Past the hour, for hourly. */
  minute: number;
  weekday: number;
  day: number;
  cron: string;
  webhook: boolean;
}

const pad = (n: number) => String(n).padStart(2, "0");

export function formFrom(r?: Pick<PublicRoutine, "name" | "prompt" | "schedule" | "webhook">): RoutineForm {
  const form: RoutineForm = {
    name: r?.name ?? "",
    prompt: r?.prompt ?? "",
    kind: r ? "none" : "daily",
    time: "09:00",
    minute: 0,
    weekday: 1,
    day: 1,
    cron: r?.schedule ?? "",
    webhook: r?.webhook ?? false,
  };
  const p = cronToPreset(r?.schedule);
  if (r) form.kind = p.kind;
  if ("hour" in p) form.time = `${pad(p.hour)}:${pad(p.minute)}`;
  if (p.kind === "hourly") form.minute = p.minute;
  if (p.kind === "weekly") form.weekday = p.weekday;
  if (p.kind === "monthly") form.day = p.day;
  return form;
}

function clock(time: string): { hour: number; minute: number } | undefined {
  const m = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  if (!m) return undefined;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  return hour <= 23 && minute <= 59 ? { hour, minute } : undefined;
}

/** The form's schedule as cron: undefined for none, or "" when the time can't be read. */
export function formCron(f: RoutineForm): string | undefined {
  if (f.kind === "none") return undefined;
  if (f.kind === "hourly") return presetToCron({ kind: "hourly", minute: f.minute });
  if (f.kind === "custom") return f.cron.trim();
  const at = clock(f.time);
  if (!at) return "";
  if (f.kind === "weekly") return presetToCron({ kind: "weekly", weekday: f.weekday, ...at });
  if (f.kind === "monthly") return presetToCron({ kind: "monthly", day: f.day, ...at });
  return presetToCron({ kind: f.kind, ...at });
}

/** What's wrong with the form, field by field, before it goes to the gateway (which checks again). */
export function formProblems(f: RoutineForm): { name?: string; prompt?: string; schedule?: string } {
  const out: { name?: string; prompt?: string; schedule?: string } = {};
  if (f.name.trim() === "") out.name = "Give the routine a name.";
  if (f.prompt.trim() === "") out.prompt = "Say what the routine should do.";
  const cron = formCron(f);
  if (f.kind === "custom" && cron === "") out.schedule = "Write a schedule in cron, like 0 9 * * 1-5.";
  else if (cron === "") out.schedule = "Pick a time.";
  else if (cron !== undefined) {
    const parsed = parseSchedule(cron);
    if (!parsed.ok) out.schedule = parsed.error;
  } else if (!f.webhook) out.schedule = "Give it a schedule or turn on its webhook, or it would never run.";
  return out;
}

/** The new routine the form describes. */
export function formToNew(f: RoutineForm): NewRoutine {
  const schedule = formCron(f);
  return {
    name: f.name.trim(),
    prompt: f.prompt.trim(),
    ...(schedule ? { schedule } : {}),
    ...(f.webhook ? { webhook: true } : {}),
  };
}

/** What the form changes on a saved routine: only what differs. */
export function formToChange(f: RoutineForm, saved: PublicRoutine): RoutineChange {
  const change: RoutineChange = {};
  if (f.name.trim() !== saved.name) change.name = f.name.trim();
  if (f.prompt.trim() !== saved.prompt) change.prompt = f.prompt.trim();
  const schedule = formCron(f);
  const before = saved.schedule ? normalized(saved.schedule) : undefined;
  const after = schedule ? normalized(schedule) : undefined;
  if (after !== before) change.schedule = schedule ?? null;
  if (f.webhook !== saved.webhook) change.webhook = f.webhook;
  return change;
}

/** A schedule by what it matches, so "MON-FRI" and "1-5" are the same; text that doesn't read stays as it is. */
const normalized = (cron: string) => {
  const p = parseSchedule(cron);
  if (!p.ok) return cron.trim();
  const { minute, hour, day, month, weekday } = p.schedule;
  return [minute, hour, day, month, weekday].map((f) => `${f.any ? "*" : ""}${f.values.join(",")}`).join(" ");
};

/** A time soon, short: "Today 9:00", "Tomorrow 9:00", "Tue 9:00" within the week, else "Dec 14, 9:00". */
export function whenText(ms: number, now: number): string {
  const d = new Date(ms);
  const time = `${d.getHours()}:${pad(d.getMinutes())}`;
  const startOf = (t: number) => new Date(new Date(t).setHours(0, 0, 0, 0)).getTime();
  const days = Math.round((startOf(ms) - startOf(now)) / 86_400_000);
  if (days === 0) return `Today ${time}`;
  if (days === 1) return `Tomorrow ${time}`;
  if (days > 1 && days < 7) return `${SHORT_DAYS[d.getDay()]} ${time}`;
  return `${SHORT_MONTHS[d.getMonth()]} ${d.getDate()}, ${time}`;
}

/** The form's next run in words, or why there isn't one. */
export function formNextRun(f: RoutineForm, now: number): string | undefined {
  const cron = formCron(f);
  if (!cron) return undefined;
  const parsed = parseSchedule(cron);
  if (!parsed.ok) return undefined;
  const next = nextRun(parsed.schedule, now);
  return next === undefined ? undefined : `${describeSchedule(parsed.schedule)}. Next: ${whenText(next, now)}`;
}

/** A routine's line under its name in a list. */
export function routineSubtitle(r: PublicRoutine, now: number): string {
  if (r.paused) return "Paused";
  const parts: string[] = [];
  if (r.scheduleText) parts.push(r.scheduleText);
  if (r.nextRunAt !== undefined) {
    const when = whenText(r.nextRunAt, now);
    parts.push(`next ${when.startsWith("To") ? when[0]?.toLowerCase() + when.slice(1) : when}`);
  }
  if (!r.schedule) parts.push(r.webhook ? "Webhook only" : "Not scheduled");
  else if (r.webhook) parts.push("webhook");
  return parts.join(" · ");
}

/** The line over a message a routine started: "Routine · Inbox", "· late", "· webhook" or "· run now". */
export function routineLabel(mark: RoutineMark): string {
  const how = mark.trigger === "webhook" ? " · webhook" : mark.trigger === "manual" ? " · run now" : "";
  return `Routine · ${mark.name}${how}${mark.late ? " · late" : ""}`;
}

const ROUTINE_TOOLS = new Set(["create_routine", "update_routine", "delete_routine"]);

/**
 * A routine tool's approval card as a question ("Create the routine "Inbox"?") and what it'll do, which is "" for a
 * question that says it all (delete); else undefined. The question ends at the routine's quoted name, so a "? " in
 * the name doesn't cut it short.
 */
export function routineCardView(
  body: Extract<EntryBody, { kind: "approval" }>,
): { prompt: string; detail: string } | undefined {
  if (!ROUTINE_TOOLS.has(body.tool)) return undefined;
  const end = body.summary.indexOf('"? ');
  if (end < 0) return { prompt: body.summary, detail: "" };
  return { prompt: body.summary.slice(0, end + 2), detail: body.summary.slice(end + 3) };
}
