// Times startup steps (#403) so a slow launch can be diagnosed from the log: one `[startup] <step> <ms>` line each.

export interface StartupTimer {
  /** Logs `[startup] <step> <ms>`, the time since the process started (steps may finish in any order). */
  step(name: string): void;
}

export interface StartupClock {
  /** Milliseconds; `performance.now()` counts from the process's start, so module loading is included. */
  now(): number;
  /** The time that counts as 0. */
  origin: number;
  log(line: string): void;
}

const processClock: StartupClock = { now: () => performance.now(), origin: 0, log: (line) => console.log(line) };

export function startupTimer(clock: StartupClock = processClock): StartupTimer {
  return { step: (name) => clock.log(startupLine(name, clock.now() - clock.origin)) };
}

/** One line per step, in whole milliseconds. */
export function startupLine(name: string, ms: number): string {
  return `[startup] ${name} ${Math.max(0, Math.round(ms))}`;
}
