// The routine screens' logic (#33): the editor's form and schedule, list lines, message labels, approval cards.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { EntryBody, PublicRoutine } from "../../server/src/types.ts";
import {
  formCron,
  formFrom,
  formNextRun,
  formProblems,
  formToChange,
  formToNew,
  routineCardView,
  routineLabel,
  routineSubtitle,
  whenText,
} from "../src/renderer/src/routines/routine-form.ts";

const at = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
const MONDAY_8 = at(2026, 11, 30, 8, 0);

const routine = (extra: Partial<PublicRoutine> = {}): PublicRoutine => ({
  id: "r1",
  botId: "nova",
  name: "Inbox",
  prompt: "Sort the inbox.",
  schedule: "0 9 * * 1-5",
  webhook: false,
  paused: false,
  createdAt: 0,
  scheduleText: "Weekdays at 9:00",
  nextRunAt: at(2026, 11, 30, 9, 0),
  ...extra,
});

test("routine form: a saved schedule opens as its preset, and goes back to the same cron", () => {
  const f = formFrom(routine());
  assert.equal(f.kind, "weekdays");
  assert.equal(f.time, "09:00");
  assert.equal(formCron(f), "0 9 * * 1-5");
  assert.equal(formFrom(routine({ schedule: "30 * * * *" })).kind, "hourly");
  assert.equal(formFrom(routine({ schedule: "0 9 * * 3" })).weekday, 3);
  assert.equal(formFrom(routine({ schedule: "0 9 15 * *" })).day, 15);
  const custom = formFrom(routine({ schedule: "0 9,17 * * *" }));
  assert.equal(custom.kind, "custom");
  assert.equal(formCron(custom), "0 9,17 * * *");
  assert.equal(formFrom(routine({ schedule: undefined, webhook: true })).kind, "none");
  assert.equal(formFrom().kind, "daily", "a new routine starts as every day at 9:00");
});

test("routine form: each schedule kind becomes cron", () => {
  const base = formFrom();
  assert.equal(formCron({ ...base, kind: "none" }), undefined);
  assert.equal(formCron({ ...base, kind: "hourly", minute: 15 }), "15 * * * *");
  assert.equal(formCron({ ...base, kind: "daily", time: "07:05" }), "5 7 * * *");
  assert.equal(formCron({ ...base, kind: "weekly", weekday: 0, time: "18:30" }), "30 18 * * 0");
  assert.equal(formCron({ ...base, kind: "monthly", day: 1, time: "09:00" }), "0 9 1 * *");
  assert.equal(formCron({ ...base, kind: "daily", time: "" }), "", "no time yet");
});

test("routine form: problems are found before saving, in words", () => {
  const empty = formProblems({ ...formFrom(), name: " ", prompt: "" });
  assert.match(empty.name ?? "", /name/);
  assert.match(empty.prompt ?? "", /should do/);
  const ok = { ...formFrom(), name: "A", prompt: "x" };
  assert.deepEqual(formProblems(ok), {});
  assert.match(formProblems({ ...ok, kind: "custom", cron: "* * * * *" }).schedule ?? "", /every 5 minutes/);
  assert.match(formProblems({ ...ok, kind: "daily", time: "" }).schedule ?? "", /Pick a time/);
  assert.match(formProblems({ ...ok, kind: "custom", cron: " " }).schedule ?? "", /cron, like/);
  assert.match(formProblems({ ...ok, kind: "none" }).schedule ?? "", /never run/);
  assert.deepEqual(formProblems({ ...ok, kind: "none", webhook: true }), {}, "a webhook alone is fine");
});

test("routine form: a new routine, and a change that holds only what differs", () => {
  const f = { ...formFrom(), name: " Inbox ", prompt: " Sort it. ", kind: "weekdays" as const, webhook: true };
  assert.deepEqual(formToNew(f), { name: "Inbox", prompt: "Sort it.", schedule: "0 9 * * 1-5", webhook: true });

  const saved = routine();
  assert.deepEqual(formToChange(formFrom(saved), saved), {}, "nothing changed");
  assert.deepEqual(formToChange({ ...formFrom(saved), time: "10:00" }, saved), { schedule: "0 10 * * 1-5" });
  assert.deepEqual(formToChange({ ...formFrom(saved), kind: "none", webhook: true }, saved), {
    schedule: null,
    webhook: true,
  });
  // The same schedule written another way isn't a change.
  const named = routine({ schedule: "0 9 * * MON-FRI" });
  assert.deepEqual(formToChange({ ...formFrom(named), kind: "weekdays" }, named), {});
});

test("routine form: when, in short words", () => {
  assert.equal(whenText(at(2026, 11, 30, 9, 5), MONDAY_8), "Today 9:05");
  assert.equal(whenText(at(2026, 12, 1, 9, 0), MONDAY_8), "Tomorrow 9:00");
  assert.equal(whenText(at(2026, 12, 3, 18, 30), MONDAY_8), "Thu 18:30");
  assert.equal(whenText(at(2026, 12, 14, 9, 0), MONDAY_8), "Dec 14, 9:00");
  assert.equal(formNextRun({ ...formFrom(), kind: "weekdays" }, MONDAY_8), "Weekdays at 9:00. Next: Today 9:00");
  assert.equal(formNextRun({ ...formFrom(), kind: "none" }, MONDAY_8), undefined);
});

test("routine list: each routine's line", () => {
  assert.equal(routineSubtitle(routine(), MONDAY_8), "Weekdays at 9:00 · next today 9:00");
  assert.equal(routineSubtitle(routine({ webhook: true }), MONDAY_8), "Weekdays at 9:00 · next today 9:00 · webhook");
  assert.equal(routineSubtitle(routine({ paused: true }), MONDAY_8), "Paused");
  const hookOnly = routine({ schedule: undefined, scheduleText: undefined, nextRunAt: undefined, webhook: true });
  assert.equal(routineSubtitle(hookOnly, MONDAY_8), "Webhook only");
});

test("routine chat: the label over a routine's message, and its tools' approval cards", () => {
  assert.equal(routineLabel({ id: "r1", name: "Inbox", trigger: "schedule" }), "Routine · Inbox");
  assert.equal(routineLabel({ id: "r1", name: "Inbox", trigger: "schedule", late: true }), "Routine · Inbox · late");
  assert.equal(routineLabel({ id: "r1", name: "Inbox", trigger: "webhook" }), "Routine · Inbox · webhook");
  assert.equal(routineLabel({ id: "r1", name: "Inbox", trigger: "manual" }), "Routine · Inbox · run now");

  const card = (tool: string, summary: string): Extract<EntryBody, { kind: "approval" }> => ({
    kind: "approval",
    tool,
    summary,
    input: {},
    state: "pending",
  });
  assert.deepEqual(routineCardView(card("create_routine", 'Create the routine "Inbox"? Weekdays at 9:00: Sort it.')), {
    prompt: 'Create the routine "Inbox"?',
    detail: "Weekdays at 9:00: Sort it.",
  });
  assert.deepEqual(routineCardView(card("delete_routine", 'Delete the routine "Inbox"?')), {
    prompt: 'Delete the routine "Inbox"?',
    detail: "",
  });
  assert.deepEqual(routineCardView(card("create_routine", 'Create the routine "Ready? Go"? Every day at 9:00: Go.')), {
    prompt: 'Create the routine "Ready? Go"?',
    detail: "Every day at 9:00: Go.",
  });
  assert.equal(routineCardView(card("write_file", "Write notes.md")), undefined, "other tools as before");
});
