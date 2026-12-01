// Sign-in attempts (#160): five free tries per name and per address, then a growing wait, at most 15 minutes.
const FREE_TRIES = 5;
const FIRST_WAIT_MS = 30 * 1000;
const MAX_WAIT_MS = 15 * 60 * 1000;
/** Failures older than this are forgotten. */
const FORGET_MS = 60 * 60 * 1000;
/** Keys kept at most; the oldest go first, so a flood of names can't grow memory without end. */
const MAX_KEYS = 10_000;

type Entry = { failures: number; last: number };

export class SignInLimiter {
  private readonly entries = new Map<string, Entry>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** Milliseconds until another try is allowed for any of `keys`, or 0. */
  waitFor(keys: string[]): number {
    const at = this.now();
    let wait = 0;
    for (const key of keys) {
      const e = this.entries.get(key);
      if (!e || at - e.last > FORGET_MS || e.failures < FREE_TRIES) continue;
      const delay = Math.min(MAX_WAIT_MS, FIRST_WAIT_MS * 2 ** (e.failures - FREE_TRIES));
      wait = Math.max(wait, e.last + delay - at);
    }
    return Math.max(0, wait);
  }

  failed(keys: string[]): void {
    const at = this.now();
    for (const key of keys) {
      const e = this.entries.get(key);
      const failures = e && at - e.last <= FORGET_MS ? e.failures + 1 : 1;
      this.entries.delete(key);
      this.entries.set(key, { failures, last: at });
    }
    while (this.entries.size > MAX_KEYS) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  succeeded(keys: string[]): void {
    for (const key of keys) this.entries.delete(key);
  }
}
