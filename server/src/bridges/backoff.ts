// Reconnect pacing for bridges (FR-MSG-9): 1 s doubling to 60 s with jitter, the app's retry-after honoured.

export const BACKOFF_MIN_MS = 1_000;
export const BACKOFF_MAX_MS = 60_000;

/** Waits `ms`, or rejects with the signal's reason as soon as it fires. */
export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
    };
    const stop = () => {
      done();
      reject(signal.reason);
    };
    const timer = setTimeout(
      () => {
        done();
        resolve();
      },
      Math.max(0, ms),
    );
    signal.addEventListener("abort", stop, { once: true });
  });
}

export interface BackoffOptions {
  minMs?: number;
  maxMs?: number;
  /** 0 ≤ n < 1; Math.random by default. */
  random?: () => number;
}

/**
 * The delay before each next attempt. Full-range doubling with "equal jitter": half the step is fixed, half random,
 * so many bridges failing together don't all come back at once, and the wait never drops below half the step.
 */
export class Backoff {
  private attempt = 0;
  private readonly minMs: number;
  private readonly maxMs: number;
  private readonly random: () => number;

  constructor(opts: BackoffOptions = {}) {
    this.minMs = opts.minMs ?? BACKOFF_MIN_MS;
    this.maxMs = opts.maxMs ?? BACKOFF_MAX_MS;
    this.random = opts.random ?? Math.random;
  }

  /** The next delay; with `retryAfterMs` from the app, at least that (it may be longer than the cap). */
  next(retryAfterMs?: number): number {
    const step = Math.min(this.maxMs, this.minMs * 2 ** this.attempt);
    this.attempt = Math.min(this.attempt + 1, 30);
    const jittered = Math.round(step / 2 + (step / 2) * this.random());
    return retryAfterMs === undefined ? jittered : Math.max(retryAfterMs, jittered);
  }

  /** After a good connection: the next failure waits the shortest time again. */
  reset(): void {
    this.attempt = 0;
  }
}
