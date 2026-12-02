// The phone's Platform (issue 176): the web Platform's gateway with this device's token instead of a cookie (the
// app's pages are on Capacitor's own origin), sends that wait out a flaky network, and QR scanning for pairing.
import { SendQueue } from "../../packages/client/src/send-queue.ts";
import type { Platform } from "../../packages/contracts/src/platform.ts";
import { type Storage, webPlatform } from "../../web/src/web-platform.ts";
import type { Paired } from "./device.ts";

/** Every request: this device's token. No cookie: the app never has one. */
export function tokenFetch(token: string, base: typeof fetch = fetch): typeof fetch {
  return (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set("authorization", `Bearer ${token}`);
    return base(input, { ...init, headers, credentials: "omit" });
  };
}

/** Resolves when the phone is online again, or after a while (a server restarting looks the same). */
export function waitForNetwork(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      window.removeEventListener("online", done);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, navigator.onLine ? 3000 : 30_000);
    window.addEventListener("online", done, { once: true });
    signal.addEventListener("abort", done, { once: true });
  });
}

const SENDS = new Set(["sendMessage", "sendRoomMessage"]);

export function mobilePlatform(opts: {
  paired: Paired;
  version: string;
  storage: Storage | undefined;
  onSignedOut(): void;
  scanCode?: () => Promise<string | undefined>;
  onOpenChat?: Platform["onOpenChat"];
  push?: Platform["push"];
  fetch?: typeof fetch;
}): Platform {
  const web = webPlatform({
    baseUrl: opts.paired.gateway,
    version: opts.version,
    storage: opts.storage,
    onSignedOut: opts.onSignedOut,
    fetch: tokenFetch(opts.paired.token, opts.fetch),
  });
  const queue = new SendQueue({ waitForNetwork });
  return {
    ...web,
    kind: "mobile",
    gateway: {
      ...web.gateway,
      // A message sent in a tunnel goes once the phone is back online, in order; it shows as pending meanwhile.
      call: (name, ...args) =>
        SENDS.has(name)
          ? queue
              .run(async () => {
                const r = await web.gateway.call(name, ...args);
                if (!r.ok && r.error.status === 0) throw Object.assign(new Error(r.error.message), { status: 0 });
                return r;
              })
              .catch((err: unknown) => ({
                ok: false as const,
                error: { message: err instanceof Error ? err.message : String(err), status: 0 },
              }))
          : web.gateway.call(name, ...args),
    },
    ...(opts.scanCode ? { scanCode: opts.scanCode } : {}),
    ...(opts.onOpenChat ? { onOpenChat: opts.onOpenChat } : {}),
    ...(opts.push ? { push: opts.push } : {}),
  };
}
