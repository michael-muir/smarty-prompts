// The web Platform (issue 175): the gateway through packages/client in the page, signed in by the session cookie
// (HttpOnly: the page never holds a token), and the app's own settings in this browser's storage.
import { isClientCall, runCall } from "../../packages/client/src/calls.ts";
import { GatewayClient, GatewayError } from "../../packages/client/src/gateway-client.ts";
import type { StreamState } from "../../packages/client/src/subscribe.ts";
import type { CallName, CallResult, Calls, StreamEvent } from "../../packages/contracts/src/gateway-calls.ts";
import type { LocalSettingsStore, Platform, UpdateControls } from "../../packages/contracts/src/platform.ts";
import { type AppSettings, DEFAULT_SETTINGS, parseSettings } from "../../packages/contracts/src/settings.ts";

/** Every request: the session cookie (same origin), and the header a cross-site form can't send. */
export function sessionFetch(base: typeof fetch = fetch): typeof fetch {
  return (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set("x-smartyprompts", "1");
    return base(input, { ...init, headers, credentials: "same-origin" });
  };
}

/** A storage that may throw (private windows, blocked site data): reads fall back, writes are best effort. */
export interface Storage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const SETTINGS_KEY = "smartyprompts.settings";

export function browserSettings(storage: Storage | undefined): LocalSettingsStore {
  const listeners = new Set<(s: AppSettings) => void>();
  const read = (): AppSettings => {
    try {
      const raw = storage?.getItem(SETTINGS_KEY);
      // A browser that never opened the app has nothing to set up: the server's owner did that.
      return raw ? parseSettings(JSON.parse(raw)) : { ...DEFAULT_SETTINGS, onboarded: true };
    } catch (err) {
      console.warn("Couldn't read this browser's settings; using the defaults", err);
      return { ...DEFAULT_SETTINGS, onboarded: true };
    }
  };
  return {
    get: async () => read(),
    set: async (patch) => {
      const next = { ...read(), ...patch };
      try {
        storage?.setItem(SETTINGS_KEY, JSON.stringify(next));
      } catch (err) {
        console.warn("Couldn't save this browser's settings; they last until the page closes", err);
      }
      for (const l of listeners) l(next);
      return next;
    },
    onChange: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    onOpen: () => () => {},
  };
}

export function webPlatform(opts: {
  baseUrl: string;
  version: string;
  storage: Storage | undefined;
  updates?: UpdateControls;
  /** The session ended (signed out elsewhere, or this device removed): back to signing in. */
  onSignedOut(): void;
  fetch?: typeof fetch;
}): Platform {
  const client = new GatewayClient({ baseUrl: opts.baseUrl, fetch: sessionFetch(opts.fetch) });
  const result = async <K extends CallName>(
    name: K,
    args: Calls[K]["args"],
    signal?: AbortSignal,
  ): Promise<CallResult<Calls[K]["result"]>> => {
    if (!isClientCall(name)) {
      return { ok: false, error: { message: "That works in the desktop app, not in a browser.", status: 0 } };
    }
    try {
      return { ok: true, value: await runCall(client, name, args as never, signal) };
    } catch (err) {
      const status = err instanceof GatewayError ? err.status : 0;
      if (status === 401) opts.onSignedOut();
      return { ok: false, error: { message: err instanceof Error ? err.message : String(err), status } };
    }
  };
  const stream = (start: (signal: AbortSignal) => Promise<void>, onEvent: (e: StreamEvent) => void) => {
    const controller = new AbortController();
    start(controller.signal).then(
      () => onEvent({ kind: "ended" }),
      (err: unknown) => {
        if (controller.signal.aborted) return;
        if (err instanceof Error && "status" in err && err.status === 401) opts.onSignedOut();
        onEvent({ kind: "ended", error: err instanceof Error ? err.message : String(err) });
      },
    );
    return () => controller.abort();
  };
  const common = (signal: AbortSignal, onEvent: (e: StreamEvent) => void) => ({
    signal,
    onState: (state: StreamState) => onEvent({ kind: "state", state }),
    onError: (err: unknown) => onEvent({ kind: "error", message: err instanceof Error ? err.message : String(err) }),
  });
  return {
    kind: "web",
    gateway: {
      call: (name, ...args) => result(name, args),
      callAbortable: (signal, name, ...args) => result(name, args, signal),
      connection: async () => {
        try {
          if (await client.health()) return { ok: true, url: opts.baseUrl, spawned: false };
        } catch (err) {
          if (err instanceof GatewayError && err.status === 401) opts.onSignedOut();
          return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
        return { ok: false, error: "The server isn't answering. It may be restarting." };
      },
      subscribe: (botId, since, onEvent) =>
        stream(
          (signal) =>
            client.subscribe(botId, {
              ...common(signal, onEvent),
              since,
              onEntry: (entry) => onEvent({ kind: "entry", entry }),
            }),
          onEvent,
        ),
      subscribeRoom: (roomId, since, onEvent) =>
        stream(
          (signal) =>
            client.subscribe(roomId, {
              ...common(signal, onEvent),
              since,
              room: true,
              onEntry: (entry) => onEvent({ kind: "entry", entry }),
            }),
          onEvent,
        ),
      activity: (onEvent) =>
        stream(
          (signal) =>
            client.activity({ ...common(signal, onEvent), onActivity: (bots) => onEvent({ kind: "activity", bots }) }),
          onEvent,
        ),
    },
    version: async () => opts.version,
    ready: () => {},
    settings: browserSettings(opts.storage),
    ...(opts.updates ? { updates: opts.updates } : {}),
  };
}
