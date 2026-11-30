// Routine schedules (#33): reading cron, when it next runs, the 5-minute floor, and what it says in words.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  cronToPreset,
  describeSchedule,
  lastRunAtOrBefore,
  nextRun,
  type Preset,
  parseSchedule,
  presetToCron,
  type Schedule,
} from "../src/routines/schedule.ts";

const parse = (text: string): Schedule => {
  const p = parseSchedule(text);
  if (!p.ok) throw new Error(`${text}: ${p.error}`);
  return p.schedule;
};
const error = (text: string): string => {
  const p = parseSchedule(text);
  assert.equal(p.ok, false, `${text} should be refused`);
  return p.ok ? "" : p.error;
};
/** A local time, as nextRun works in local time. */
const at = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
const next = (text: string, from: number) => nextRun(parse(text), from);

test("schedule: each field form reads", () => {
  assert.deepEqual(parse("*/15 * * * *").minute.values, [0, 15, 30, 45]);
  assert.deepEqual(parse("0 9-17/2 * * *").hour.values, [9, 11, 13, 15, 17]);
  assert.deepEqual(parse("0 9 1,15 * *").day.values, [1, 15]);
  assert.deepEqual(parse("0 9 * JAN-MAR *").month.values, [1, 2, 3]);
  assert.deepEqual(parse("0 9 * * mon-fri").weekday.values, [1, 2, 3, 4, 5]);
  assert.deepEqual(parse("0 9 * * 7").weekday.values, [0], "7 is Sunday");
  assert.deepEqual(parse("0 10/6 * * *").hour.values, [10, 16, 22], "a start with a step runs on to the end");
  assert.equal(parse("  0   9 * *   mon ").text, "0 9 * * MON", "tidied");
});

test("schedule: mistakes are said in words", () => {
  assert.match(error("0 9 * *"), /five parts/);
  assert.match(error("60 9 * * *"), /minute must be 0 to 59/);
  assert.match(error("0 24 * * *"), /hour must be 0 to 23/);
  assert.match(error("0 9 0 * *"), /day of the month must be 1 to 31/);
  assert.match(error("0 9 * FOO *"), /month must be 1 to 12, or a name like FEB/);
  assert.match(error("0 9 * * 1-"), /day of the week/);
  assert.match(error("0 17-9 * * *"), /low to high/);
  assert.match(error("*/0 * * * *"), /step/);
  assert.match(error("0 0 31 2 *"), /never comes round/);
});

test("schedule: no more often than every 5 minutes", () => {
  assert.match(error("* * * * *"), /every 5 minutes/);
  assert.match(error("*/2 * * * *"), /every 5 minutes/);
  assert.match(error("0,3 9 * * *"), /every 5 minutes/);
  assert.match(error("59,1 9-10 * * *"), /every 5 minutes/, "9:59 then 10:01, across the hour");
  assert.equal(parseSchedule("58 9,10 * * *").ok, true, "9:58 then 10:58");
  assert.equal(parseSchedule("*/5 * * * *").ok, true);
  assert.equal(parseSchedule("0,30 * * * *").ok, true);
});

test("schedule: the next run", () => {
  const mon9 = at(2026, 11, 30, 9, 0); // a Monday
  assert.equal(next("0 9 * * *", at(2026, 11, 30, 8, 59)), mon9);
  assert.equal(next("0 9 * * *", mon9), at(2026, 12, 1, 9, 0), "strictly after");
  assert.equal(next("30 * * * *", at(2026, 11, 30, 9, 31)), at(2026, 11, 30, 10, 30));
  assert.equal(next("0 9 * * 1-5", at(2026, 12, 4, 10)), at(2026, 12, 7, 9), "Friday after 9 → Monday");
  assert.equal(next("0 0 1 * *", at(2026, 12, 15)), at(2027, 1, 1), "over the year end");
  assert.equal(next("0 12 29 2 *", at(2026, 3, 1)), at(2028, 2, 29, 12), "the next leap day");
  // Day of month and day of week both restricted: either one.
  assert.equal(next("0 9 15 * MON", at(2026, 12, 1, 10)), at(2026, 12, 7, 9), "a Monday before the 15th");
  assert.equal(next("0 9 15 * SUN", at(2026, 12, 14, 10)), at(2026, 12, 15, 9), "the 15th before a Sunday");
  // Seconds are ignored: a time with seconds still finds the minute after.
  assert.equal(next("*/5 * * * *", at(2026, 11, 30, 9, 0) + 30_000), at(2026, 11, 30, 9, 5));
});

test("schedule: the latest time before now, for missed runs", () => {
  const s = parse("0 * * * *");
  assert.equal(lastRunAtOrBefore(s, at(2026, 11, 30, 6), at(2026, 11, 30, 9, 30)), at(2026, 11, 30, 9));
  assert.equal(lastRunAtOrBefore(s, at(2026, 11, 30, 9), at(2026, 11, 30, 9, 30)), undefined, "none after 9:00");
});

test("schedule: in words", () => {
  const words = (t: string) => describeSchedule(parse(t));
  assert.equal(words("*/15 * * * *"), "Every 15 minutes");
  assert.equal(words("30 * * * *"), "Every hour at :30");
  assert.equal(words("0 */6 * * *"), "Every 6 hours at :00");
  assert.equal(words("0 9 * * *"), "Every day at 9:00");
  assert.equal(words("5 9 * * 1-5"), "Weekdays at 9:05");
  assert.equal(words("0 10 * * 0,6"), "Weekends at 10:00");
  assert.equal(words("0 9 * * MON"), "Mondays at 9:00");
  assert.equal(words("30 18 * * 1,4"), "Mondays and Thursdays at 18:30");
  assert.equal(words("0 9 1 * *"), "On the 1st of each month at 9:00");
  assert.equal(words("0 9 22 * *"), "On the 22nd of each month at 9:00");
  assert.equal(words("0 9 * 1 *"), "Custom: 0 9 * 1 *");
  assert.equal(words("0 9,17 * * *"), "Custom: 0 9,17 * * *");
});

test("schedule: the editor's presets go to cron and back", () => {
  const presets: Preset[] = [
    { kind: "none" },
    { kind: "hourly", minute: 15 },
    { kind: "daily", hour: 9, minute: 0 },
    { kind: "weekdays", hour: 8, minute: 30 },
    { kind: "weekly", weekday: 3, hour: 18, minute: 0 },
    { kind: "monthly", day: 1, hour: 9, minute: 0 },
    { kind: "custom", cron: "0 9,17 * * *" },
  ];
  for (const p of presets) assert.deepEqual(cronToPreset(presetToCron(p)), p);
  assert.deepEqual(cronToPreset("0 9 * * MON"), { kind: "weekly", weekday: 1, hour: 9, minute: 0 }, "names too");
  assert.deepEqual(cronToPreset("not cron"), { kind: "custom", cron: "not cron" }, "kept for the user to fix");
});
