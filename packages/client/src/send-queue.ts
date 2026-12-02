// Sends on a flaky network (FR-MO-3, issue 176): one at a time, in order; a send that can't reach the gateway waits
// until the network is back and tries again. A refusal from the gateway isn't retried: it's the answer.

/** A send that never reached the gateway (no status): offline, or the connection dropped. */
export const isNetworkError = (err: unknown): boolean =>
  typeof err === "object" && err !== null && "status" in err ? err.status === 0 : err instanceof TypeError;

export interface SendQueueOptions {
  /** Resolves when it's worth trying again (the network came back, or a moment passed). */
  waitForNetwork(signal: AbortSignal): Promise<void>;
  /** Tries per send before giving up and showing the error. */
  maxTries?: number;
  isNetworkError?: (err: unknown) => boolean;
}

export class SendQueue {
  private tail: Promise<unknown> = Promise.resolve();
  private readonly opts: SendQueueOptions;

  constructor(opts: SendQueueOptions) {
    this.opts = opts;
  }

  /** Runs `send` after every send queued before it; retries it while the network is down. */
  run<T>(send: () => Promise<T>, signal: AbortSignal = new AbortController().signal): Promise<T> {
    const go = async (): Promise<T> => {
      const tries = this.opts.maxTries ?? 20;
      const network = this.opts.isNetworkError ?? isNetworkError;
      for (let attempt = 1; ; attempt++) {
        signal.throwIfAborted();
        try {
          return await send();
        } catch (err) {
          if (!network(err) || attempt >= tries) throw err;
          await this.opts.waitForNetwork(signal);
        }
      }
    };
    const next = this.tail.then(go, go);
    // A failed send doesn't stop the ones after it.
    this.tail = next.catch(() => undefined);
    return next;
  }
}
