// Routine schedules (#33): five-field cron in the computer's local time, when it next runs, and what it says in words.
// Shared by the gateway and the app's routine editor, so it has no Node imports.

/** One field's allowed values, as a sorted list, and whether it was `*` (which matters for day of month and week). */
interface Field {
  values: number[];
  any: boolean;
}

export interface Schedule {
  /** The cron text, tidied: single spaces, upper-case names. */
  text: string;
  minute: Field;
  hour: Field;
  day: Field;
  month: Field;
  /** 0 to 6, Sunday 0 (7 is read as 0). */
  weekday: Field;
}

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const DAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];

const SPECS = [
  { label: "minute", min: 0, max: 59 },
  { label: "hour", min: 0, max: 23 },
  { label: "day of the month", min: 1, max: 31 },
  { label: "month", min: 1, max: 12, names: MONTHS, base: 1 },
  { label: "day of the week", min: 0, max: 7, names: DAYS, base: 0 },
] as const;

type Spec = (typeof SPECS)[number];

/** The fewest minutes allowed between two runs: each one costs model time, and a bot can create routines. */
export const MIN_GAP_MINUTES = 5;

export type Parsed = { ok: true; schedule: Schedule } | { ok: false; error: string };

/** Reads a cron schedule, or says in words what's wrong with it. */
export function parseSchedule(input: string): Parsed {
  const parts = input.trim().split(/\s+/).filter(Boolean);
  if (parts.length !== 5) {
    return {
      ok: false,
      error: "A schedule has five parts: minute, hour, day of the month, month and day of the week, like 0 9 * * 1-5.",
    };
  }
  const fields: Field[] = [];
  for (const [i, spec] of SPECS.entries()) {
    const read = readField(parts[i] ?? "", spec);
    if (typeof read === "string") return { ok: false, error: read };
    fields.push(read);
  }
  const [minute, hour, day, month, weekday] = fields as [Field, Field, Field, Field, Field];
  // 7 is Sunday too.
  const days = [...new Set(weekday.values.map((d) => d % 7))].sort((a, b) => a - b);
  const schedule: Schedule = {
    text: parts.map((p) => p.toUpperCase()).join(" "),
    minute,
    hour,
    day,
    month,
    weekday: { values: days, any: weekday.any },
  };
  if (!canEverRun(schedule)) return { ok: false, error: "That schedule never comes round: no month has that date." };
  const gap = shortestGap(schedule);
  if (gap !== undefined && gap < MIN_GAP_MINUTES) {
    return { ok: false, error: `A routine can run at most every ${MIN_GAP_MINUTES} minutes.` };
  }
  return { ok: true, schedule };
}

function readField(text: string, spec: Spec): Field | string {
  const values = new Set<number>();
  const names = "names" in spec ? `, or a name like ${spec.names[1]}` : "";
  const bad = `The ${spec.label} must be ${spec.min} to ${spec.max}${names}.`;
  for (const item of text.split(",")) {
    const [range = "", stepText, extra] = item.split("/");
    if (extra !== undefined || range === "") return bad;
    let step = 1;
    if (stepText !== undefined) {
      if (!/^\d+$/.test(stepText) || Number(stepText) < 1)
        return `A step (after /) in the ${spec.label} must be 1 or more.`;
      step = Number(stepText);
    }
    let lo: number;
    let hi: number;
    if (range === "*") {
      lo = spec.min;
      hi = spec.max;
    } else {
      const [a = "", b, more] = range.split("-");
      if (more !== undefined) return bad;
      const first = value(a, spec);
      const last = b === undefined ? first : value(b, spec);
      if (first === undefined || last === undefined) return bad;
      if (last < first) return `A range in the ${spec.label} must go from low to high.`;
      lo = first;
      // "9/2" means 9 onwards, as in cron.
      hi = b === undefined && stepText !== undefined ? spec.max : last;
    }
    for (let v = lo; v <= hi; v += step) values.add(v);
  }
  return { values: [...values].sort((a, b) => a - b), any: text === "*" };
}

function value(text: string, spec: Spec): number | undefined {
  if (/^\d+$/.test(text)) {
    const n = Number(text);
    return n >= spec.min && n <= spec.max ? n : undefined;
  }
  if (!("names" in spec)) return undefined;
  const i = spec.names.indexOf(text.toUpperCase() as never);
  return i < 0 ? undefined : i + spec.base;
}

/** Whether a day matches: with both day fields restricted, either one does (as in cron). */
function dayMatches(s: Schedule, d: Date): boolean {
  const byDate = s.day.values.includes(d.getDate());
  const byWeekday = s.weekday.values.includes(d.getDay());
  if (s.day.any && s.weekday.any) return true;
  if (s.day.any) return byWeekday;
  if (s.weekday.any) return byDate;
  return byDate || byWeekday;
}

const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function canEverRun(s: Schedule): boolean {
  if (!s.weekday.any) return true;
  return s.month.values.some((m) => s.day.values.some((d) => d <= (DAYS_IN_MONTH[m - 1] ?? 0)));
}

/** How far ahead nextRun looks: leap days come round within this. */
const HORIZON_YEARS = 5;

/** The first time after `after` (ms) that the schedule runs, in local time; undefined when there's none soon. */
export function nextRun(s: Schedule, after: number): number | undefined {
  const d = new Date(after);
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1);
  const end = new Date(after);
  end.setFullYear(end.getFullYear() + HORIZON_YEARS);
  while (d.getTime() <= end.getTime()) {
    if (!s.month.values.includes(d.getMonth() + 1)) {
      d.setMonth(d.getMonth() + 1, 1);
      d.setHours(0, 0, 0, 0);
      continue;
    }
    if (!dayMatches(s, d)) {
      d.setDate(d.getDate() + 1);
      d.setHours(0, 0, 0, 0);
      continue;
    }
    if (!s.hour.values.includes(d.getHours())) {
      const later = s.hour.values.find((h) => h > d.getHours());
      if (later === undefined) {
        d.setDate(d.getDate() + 1);
        d.setHours(0, 0, 0, 0);
      } else d.setHours(later, 0, 0, 0);
      continue;
    }
    const minute = s.minute.values.find((m) => m >= d.getMinutes());
    if (minute === undefined) {
      d.setHours(d.getHours() + 1, 0, 0, 0);
      continue;
    }
    d.setMinutes(minute, 0, 0);
    // A time DST skips lands in the next hour; it's checked again from there.
    if (s.hour.values.includes(d.getHours()) && d.getMinutes() === minute) return d.getTime();
  }
  return undefined;
}

/** The latest time at or before `at` the schedule ran, looking back no further than `since`. */
export function lastRunAtOrBefore(s: Schedule, since: number, at: number): number | undefined {
  let last: number | undefined;
  for (let t = nextRun(s, since); t !== undefined && t <= at; t = nextRun(s, t)) last = t;
  return last;
}

/** The shortest gap in minutes between the next runs, from a fixed start (so a parse always gives the same answer). */
function shortestGap(s: Schedule): number | undefined {
  // Two minute values close together, in an hour it runs, are the usual way to go under the floor.
  let shortest: number | undefined;
  const m = s.minute.values;
  for (let i = 1; i < m.length; i++) {
    const gap = (m[i] ?? 0) - (m[i - 1] ?? 0);
    shortest = shortest === undefined ? gap : Math.min(shortest, gap);
  }
  // Across the hour: the last minute of one hour to the first of the next, when consecutive hours both run.
  const h = s.hour.values;
  const consecutive = h.some((x, i) => i > 0 && x - (h[i - 1] ?? 0) === 1) || (h.includes(0) && h.includes(23));
  const first = m[0];
  const last = m[m.length - 1];
  if (consecutive && first !== undefined && last !== undefined) {
    const wrap = 60 - last + first;
    shortest = shortest === undefined ? wrap : Math.min(shortest, wrap);
  }
  return shortest;
}

// ---------- In words, and the editor's presets ----------

const DAY_NAMES = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];

const pad = (n: number) => String(n).padStart(2, "0");
const clock = (h: number, m: number) => `${h}:${pad(m)}`;

function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
}

function list(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

const one = (f: Field): number | undefined => (f.values.length === 1 ? f.values[0] : undefined);
const isEvery = (f: Field, min: number, max: number) =>
  f.values.length === max - min + 1 && f.values[0] === min && f.values[f.values.length - 1] === max;

/** The schedule in a few plain words, or "Custom: <cron>" when it's not one of the usual shapes. */
export function describeSchedule(s: Schedule): string {
  const custom = `Custom: ${s.text}`;
  const minute = one(s.minute);
  const hour = one(s.hour);
  const allMonths = isEvery(s.month, 1, 12);
  const everyDay = s.day.any && s.weekday.any;
  if (!allMonths) return custom;

  // Every N minutes, all day.
  const step = stepOf(s.minute.values, 60);
  if (step !== undefined && step > 1 && s.minute.values[0] === 0 && isEvery(s.hour, 0, 23) && everyDay) {
    return `Every ${step} minutes`;
  }
  if (minute === undefined) return custom;
  if (isEvery(s.hour, 0, 23) && everyDay) return `Every hour at :${pad(minute)}`;
  const hourStep = stepOf(s.hour.values, 24);
  if (hourStep !== undefined && hourStep > 1 && s.hour.values[0] === 0 && everyDay) {
    return `Every ${hourStep} hours at :${pad(minute)}`;
  }
  if (hour === undefined) return custom;
  const at = clock(hour, minute);
  if (everyDay) return `Every day at ${at}`;
  if (s.day.any) {
    const days = s.weekday.values;
    if (days.join() === "1,2,3,4,5") return `Weekdays at ${at}`;
    if (days.join() === "0,6") return `Weekends at ${at}`;
    return `${list(days.map((d) => DAY_NAMES[d] ?? ""))} at ${at}`;
  }
  if (s.weekday.any) {
    const date = one(s.day);
    if (date !== undefined) return `On the ${ordinal(date)} of each month at ${at}`;
  }
  return custom;
}

/** The step between evenly spaced values that go all the way round, or undefined. */
function stepOf(values: number[], size: number): number | undefined {
  if (values.length < 2) return undefined;
  const step = (values[1] ?? 0) - (values[0] ?? 0);
  for (let i = 1; i < values.length; i++) if ((values[i] ?? 0) - (values[i - 1] ?? 0) !== step) return undefined;
  return size % step === 0 && values.length === size / step ? step : undefined;
}

/** The editor's schedule choices. */
export type Preset =
  | { kind: "none" }
  | { kind: "hourly"; minute: number }
  | { kind: "daily"; hour: number; minute: number }
  | { kind: "weekdays"; hour: number; minute: number }
  | { kind: "weekly"; weekday: number; hour: number; minute: number }
  | { kind: "monthly"; day: number; hour: number; minute: number }
  | { kind: "custom"; cron: string };

export function presetToCron(p: Preset): string | undefined {
  switch (p.kind) {
    case "none":
      return undefined;
    case "hourly":
      return `${p.minute} * * * *`;
    case "daily":
      return `${p.minute} ${p.hour} * * *`;
    case "weekdays":
      return `${p.minute} ${p.hour} * * 1-5`;
    case "weekly":
      return `${p.minute} ${p.hour} * * ${p.weekday}`;
    case "monthly":
      return `${p.minute} ${p.hour} ${p.day} * *`;
    case "custom":
      return p.cron.trim();
  }
}

/** The preset a saved schedule opens as in the editor; Custom when none fits. */
export function cronToPreset(cron: string | undefined): Preset {
  if (cron === undefined || cron.trim() === "") return { kind: "none" };
  const parsed = parseSchedule(cron);
  if (!parsed.ok) return { kind: "custom", cron };
  const s = parsed.schedule;
  const minute = one(s.minute);
  const hour = one(s.hour);
  const custom: Preset = { kind: "custom", cron: s.text };
  if (minute === undefined || !isEvery(s.month, 1, 12)) return custom;
  const everyDay = s.day.any && s.weekday.any;
  if (isEvery(s.hour, 0, 23) && everyDay && s.hour.any) return { kind: "hourly", minute };
  if (hour === undefined) return custom;
  if (everyDay) return { kind: "daily", hour, minute };
  if (s.day.any) {
    if (s.weekday.values.join() === "1,2,3,4,5") return { kind: "weekdays", hour, minute };
    const weekday = one(s.weekday);
    if (weekday !== undefined) return { kind: "weekly", weekday, hour, minute };
  }
  const day = one(s.day);
  if (s.weekday.any && day !== undefined) return { kind: "monthly", day, hour, minute };
  return custom;
}
