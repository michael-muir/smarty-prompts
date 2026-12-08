// Seen platform event ids (FR-MSG-9): after a reconnect or resume an app may send an event again; it's handled once.

export const DEDUPE_TTL_MS = 24 * 60 * 60 * 1000;
/** A cap so a flood can't grow memory without bound; the oldest ids go first. */
export const DEDUPE_MAX = 50_000;

export class Dedupe {
  // Insertion order is age order: Map keeps it, so pruning stops at the first id still fresh.
  private readonly seen = new Map<string, number>();
  private readonly ttlMs: number;
  private readonly max: number;
  private readonly now: () => number;

  constructor(opts: { ttlMs?: number; max?: number; now?: () => number } = {}) {
    this.ttlMs = opts.ttlMs ?? DEDUPE_TTL_MS;
    this.max = opts.max ?? DEDUPE_MAX;
    this.now = opts.now ?? Date.now;
  }

  /** True the first time `key` is seen within the TTL; false for a repeat. */
  first(key: string): boolean {
    const now = this.now();
    this.prune(now);
    if (this.seen.has(key)) return false;
    this.seen.set(key, now);
    if (this.seen.size > this.max) {
      const oldest = this.seen.keys().next();
      if (!oldest.done) this.seen.delete(oldest.value);
    }
    return true;
  }

  get size(): number {
    return this.seen.size;
  }

  private prune(now: number): void {
    for (const [key, at] of this.seen) {
      if (now - at < this.ttlMs) break;
      this.seen.delete(key);
    }
  }
}
