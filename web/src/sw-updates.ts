// The web app's updates (issue 175): a new build's service worker waiting is an update "ready"; Restart lets it take
// over and reloads the page. Shown by the UI's own update pill.
import type { UpdateControls } from "../../packages/contracts/src/platform.ts";
import type { UpdateStatus } from "../../packages/contracts/src/updates.ts";

export function serviceWorkerUpdates(): UpdateControls | undefined {
  if (!("serviceWorker" in navigator)) return undefined;
  let status: UpdateStatus = { state: "idle" };
  let waiting: ServiceWorker | null = null;
  const listeners = new Set<(s: UpdateStatus) => void>();
  const set = (s: UpdateStatus) => {
    status = s;
    for (const l of listeners) l(s);
  };
  const watch = (reg: ServiceWorkerRegistration) => {
    const ready = (w: ServiceWorker | null) => {
      if (!w || !navigator.serviceWorker.controller) return; // the first install isn't an update
      waiting = w;
      set({ state: "ready", version: "new" });
    };
    ready(reg.waiting);
    reg.addEventListener("updatefound", () => {
      const next = reg.installing;
      next?.addEventListener("statechange", () => {
        if (next.state === "installed") ready(next);
      });
    });
  };
  // Only after Restart: the first worker taking control (clients.claim) mustn't reload a page in use.
  let restarting = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (restarting) location.reload();
  });
  navigator.serviceWorker.register("/sw.js").then(watch, (err: unknown) => {
    console.warn("The app can't work offline in this browser", err);
    set({ state: "off", why: "disabled" });
  });
  return {
    get: async () => status,
    check: async () => {
      set({ state: "checking" });
      const reg = await navigator.serviceWorker.getRegistration();
      await reg?.update();
      if (status.state === "checking") set({ state: "current", checkedAt: Date.now() });
    },
    install: async () => {
      if (!waiting) return false;
      restarting = true;
      waiting.postMessage("skip-waiting");
      return true;
    },
    onStatus: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
}
