// A fake messaging app for bridge tests (#318): the test drives its connections and sees what the core sends.
import {
  type AdapterFactory,
  type BridgeAdapter,
  BridgeAuthError,
  RetryAfterError,
} from "../../src/bridges/adapter.ts";
import type { BridgeEvent, BridgeFile, BridgeKind, BridgeLimits, MessageRef, OutMessage } from "../../src/types.ts";

export const FAKE_TOKEN = "fake-token-Xq93-secret";

export const FAKE_LIMITS: BridgeLimits = { textLength: 100, editIntervalMs: 1000, canEdit: true, fileBytes: 1024 };

/** One open connection: emit events into it, or end it. */
export interface FakeConnection {
  emit(event: BridgeEvent): void;
  /** Ends the connection: closed normally, or failed with `err`. */
  end(err?: unknown): void;
  signal: AbortSignal;
}

export class FakeApp {
  readonly sent: { chatId: string; message: OutMessage }[] = [];
  readonly edits: { ref: MessageRef; message: OutMessage }[] = [];
  /** Every connect, in order. */
  readonly connections: FakeConnection[] = [];
  /** What the next connects throw at once, in order, before any opens. */
  failConnects: unknown[] = [];
  /** What the next sends throw, in order. */
  failSends: unknown[] = [];
  /** Credentials the app accepts. */
  goodToken = FAKE_TOKEN;
  /** The app's limits, read by each adapter when asked (#320 tests change them). */
  limits: BridgeLimits = FAKE_LIMITS;
  /** Files people sent, by id, for `download` (#320); none: the adapter has no download. */
  files: Map<string, Uint8Array> | undefined;
  /** What the next edits throw, in order. */
  failEdits: unknown[] = [];
  private waiters: ((c: FakeConnection) => void)[] = [];

  factory(kind: BridgeKind = "telegram"): AdapterFactory {
    return {
      kind,
      secretNames: ["botToken"],
      check: async (secrets) => {
        if (secrets.botToken !== this.goodToken) throw new BridgeAuthError(`Token ${secrets.botToken} was refused.`);
        return { account: "@fake_bot" };
      },
      create: (): BridgeAdapter => this.adapter(),
    };
  }

  /** The next connection to open (or the latest, if it is already open and not yet taken). */
  nextConnection(): Promise<FakeConnection> {
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  private adapter(): BridgeAdapter {
    let count = 0;
    const app = this;
    return {
      get limits() {
        return app.limits;
      },
      ...(this.files
        ? {
            download: async (file: BridgeFile) => {
              const content = app.files?.get(file.id);
              if (!content) throw new Error(`no file ${file.id}`);
              return content;
            },
          }
        : {}),
      connect: (signal, onEvent) => {
        const fail = this.failConnects.shift();
        if (fail !== undefined) return Promise.reject(fail);
        return new Promise<void>((resolve, reject) => {
          const end = (err?: unknown) => {
            signal.removeEventListener("abort", onAbort);
            if (err === undefined) resolve();
            else reject(err);
          };
          const onAbort = () => end();
          signal.addEventListener("abort", onAbort, { once: true });
          const c: FakeConnection = { emit: onEvent, end, signal };
          this.connections.push(c);
          const w = this.waiters.shift();
          if (w) w(c);
        });
      },
      send: async (chatId, message) => {
        const fail = this.failSends.shift();
        if (fail !== undefined) throw fail;
        this.sent.push({ chatId, message });
        count += 1;
        return { chatId, id: `m${count}` };
      },
      edit: async (ref, message) => {
        const fail = this.failEdits.shift();
        if (fail !== undefined) throw fail;
        this.edits.push({ ref, message });
      },
    };
  }
}

export const rateLimited = (ms: number) => new RetryAfterError(ms);
