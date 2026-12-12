// Starts routines when their time comes (#33). Checks every 30 seconds, so a computer waking from sleep or an app
// opening after a while catches up at once: however many times were missed, a routine runs once, marked late.
import type { Routine, RoutineTrigger } from "../types.ts";
import { lastRunAtOrBefore, nextRun, parseSchedule } from "./schedule.ts";
import type { RoutineStore } from "./store.ts";

export const CHECK_EVERY_MS = 30_000;
/** A run that starts this long after its time is marked late. */
export const LATE_AFTER_MS = 2 * 60_000;

/**
 * Starts a routine's run: "busy" when its bot is working, or still has a run a restart cut off to resume (#371), so
 * the scheduler tries again at the next check. A routine run cut off by a restart is never re-run here: its time was
 * marked due when it started, and the gateway resumes it.
 */
export type RunRoutine = (routine: Routine, trigger: RoutineTrigger, opts: { late?: true }) => "started" | "busy";

export interface SchedulerDeps {
  store: RoutineStore;
  run: RunRoutine;
  now?: () => number;
  /** Calls `fn` every `ms`; gives back the way to stop. */
  every?: (ms: number, fn: () => void) => () => void;
}

export class RoutineScheduler {
  private readonly deps: SchedulerDeps;
  private stopTimer: (() => void) | undefined;

  constructor(deps: SchedulerDeps) {
    this.deps = deps;
  }

  start(): void {
    if (this.stopTimer) return;
    const every =
      this.deps.every ??
      ((ms: number, fn: () => void) => {
        const timer = setInterval(fn, ms);
        timer.unref();
        return () => clearInterval(timer);
      });
    this.stopTimer = every(CHECK_EVERY_MS, () => this.check());
    // Straight away too: routines missed while the app was closed run as it opens.
    this.check();
  }

  stop(): void {
    this.stopTimer?.();
    this.stopTimer = undefined;
  }

  /** Runs every routine that's due. Public for tests. */
  check(): void {
    const now = (this.deps.now ?? Date.now)();
    for (const routine of this.deps.store.list()) {
      try {
        this.checkOne(routine, now);
      } catch (err) {
        console.error(`Routine ${routine.id} couldn't start:`, err);
        // Past this time, or the same error would come every 30 seconds. This runs in a timer: nothing may escape it.
        try {
          this.deps.store.markDue(routine.id, now);
        } catch (saveErr) {
          console.error(`Couldn't save routine ${routine.id}:`, saveErr);
        }
      }
    }
  }

  private checkOne(routine: Routine, now: number): void {
    if (routine.paused || !routine.schedule) return;
    const parsed = parseSchedule(routine.schedule);
    if (!parsed.ok) return;
    const due = nextRun(parsed.schedule, routine.lastDueAt);
    if (due === undefined || due > now) return;
    const late = now - due > LATE_AFTER_MS ? ({ late: true } as const) : {};
    if (this.deps.run(routine, "schedule", late) === "busy") return;
    // Every time missed up to now is dealt with by this one run.
    this.deps.store.markDue(routine.id, lastRunAtOrBefore(parsed.schedule, routine.lastDueAt, now) ?? due);
  }
}
