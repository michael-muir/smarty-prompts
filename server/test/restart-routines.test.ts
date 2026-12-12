// Routine runs across a restart (#371, FR-RUN-5): a routine's run cut off by a crash is resumed by the gateway, not
// re-run by the scheduler as missed, and the routine's history follows the resumed run.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BotBusyError } from "../src/gateway.ts";
import { RoutineScheduler } from "../src/routines/scheduler.ts";
import { RoutineStore } from "../src/routines/store.ts";
import { MemorySecretStore } from "../src/secrets.ts";
import type { TranscriptEntry } from "../src/types.ts";
import { lastOf, RestartHarness, until } from "./support/restart.ts";

const runBody = (e: TranscriptEntry | undefined) => (e?.body.kind === "run" ? e.body : undefined);

/** A harness whose gateway has routines and a scheduler on a test clock, as main.ts wires them. */
function routineHarness(clock: { now: number }) {
  const wired: { store?: RoutineStore; scheduler?: RoutineScheduler; started: string[] } = { started: [] };
  const h: RestartHarness = new RestartHarness((r) => {
    const store = new RoutineStore(h.dir, new MemorySecretStore(), () => clock.now);
    r.gateway.useRoutines(store);
    wired.store = store;
    wired.scheduler = new RoutineScheduler({
      store,
      now: () => clock.now,
      every: () => () => {},
      run: (routine, trigger, opts) => {
        try {
          r.gateway.runRoutine(routine, trigger, opts);
          wired.started.push(routine.id);
          return "started";
        } catch (err) {
          if (err instanceof BotBusyError) return "busy";
          throw err;
        }
      },
    });
  });
  const parts = () => {
    const { store, scheduler } = wired;
    if (!store || !scheduler) throw new Error("Not started.");
    return { store, scheduler };
  };
  return { h, wired, parts };
}

// Local time, as schedules are.
const at = (h: number, m: number, s = 0) => new Date(2026, 11, 7, h, m, s).getTime();

test("restart: a routine's run cut off by a crash is resumed, not re-run as missed, and its history follows it", async () => {
  const clock = { now: at(8, 30) };
  const { h, wired, parts } = routineHarness(clock);
  try {
    const r1 = await h.start();
    const routine = parts().store.create("nova", { name: "Deploy", prompt: "Deploy the site", schedule: "0 * * * *" });
    r1.provider.hangEverything = true;
    clock.now = at(9, 0, 30);
    parts().scheduler.check();
    await until(r1, (es) => es.some((e) => e.body.kind === "assistant_text"), "the routine's half reply");
    const cut = lastOf(r1.entries(), "run");
    assert.ok(cut);
    await h.crash();

    // Started again at 10:00:30: 10:00 is due, but the 09:00 run is resumed first and isn't re-run as missed.
    clock.now = at(10, 0, 30);
    const r2 = await h.start();
    const resuming = r2.gateway.resumeLeftovers();
    parts().scheduler.check();
    assert.deepEqual(wired.started, [routine.id], "nothing starts while the cut run waits to resume");
    assert.equal(parts().store.get(routine.id)?.lastDueAt, at(9, 0), "10:00 is still to run");
    await resuming;
    const runs = r2.entries().filter((e) => e.body.kind === "run");
    assert.equal(runs.length, 2, "the cut run and its resume, no fresh routine run");
    assert.equal(runBody(runs[1])?.resumes, cut.id);
    assert.equal(runBody(runs[1])?.state, "finished");

    const saved = parts().store.get(routine.id);
    const history = saved?.history ?? [];
    assert.equal(history.length, 2);
    assert.deepEqual(
      { resumed: history[0]?.resumed, resumes: history[0]?.resumes, runId: history[0]?.runId },
      { resumed: true, resumes: cut.id, runId: runs[1]?.id },
    );
    assert.equal(history[0]?.trigger, "schedule");
    assert.equal(history[0]?.outcome, "finished", "the resumed run's outcome");
    assert.equal(history[1]?.runId, cut.id);
    assert.equal(history[1]?.outcome, undefined, "the cut run has no outcome: its resume follows it");
    assert.equal(saved?.lastRun?.runId, runs[1]?.id);

    // Once the resume is done, the time missed meanwhile runs once.
    parts().scheduler.check();
    assert.deepEqual(wired.started, [routine.id, routine.id]);
    await until(
      r2,
      (es) => es.filter((e) => e.body.kind === "run" && e.body.state === "finished").length === 2,
      "the 10:00 run",
    );
    await until(r2, () => parts().store.get(routine.id)?.history?.[0]?.outcome === "finished", "its outcome");
  } finally {
    await h.cleanup();
  }
});

test("restart: a routine run that ends by itself records its outcome", async () => {
  const clock = { now: at(8, 30) };
  const { h, parts } = routineHarness(clock);
  try {
    const r1 = await h.start();
    const routine = parts().store.create("nova", { name: "Report", prompt: "Write the report", webhook: true });
    r1.gateway.runRoutine(routine, "manual");
    await until(r1, (es) => runBody(lastOf(es, "run"))?.state === "finished", "the routine's run");
    await until(r1, () => parts().store.get(routine.id)?.history?.[0]?.outcome === "finished", "the outcome");
  } finally {
    await h.cleanup();
  }
});
