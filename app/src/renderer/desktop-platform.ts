// The desktop Platform: the UI's gateway, settings, updates and window, all through the preload's window.desktop.
import type { Platform } from "../../../packages/contracts/src/platform.ts";
import { browserAudio } from "../../../packages/ui/src/voice/audio.ts";
import type { DesktopApi } from "../shared/ipc.ts";

export function desktopPlatform(api: DesktopApi): Platform {
  return {
    kind: "desktop",
    gateway: {
      call: (name, ...args) => api.call(name, ...args),
      // The id ties the abort to this call in the main process, which aborts the request to the gateway.
      callAbortable: async (signal, name, ...args) => {
        if (signal.aborted) return { ok: false, error: { message: "Stopped.", status: 0 } };
        const id = crypto.randomUUID();
        const cancel = () => api.cancelCall(id);
        signal.addEventListener("abort", cancel, { once: true });
        try {
          return await api.callWithId(id, name, ...args);
        } finally {
          signal.removeEventListener("abort", cancel);
        }
      },
      connection: () => api.connection(),
      subscribe: (botId, since, onEvent) => api.subscribe(botId, since, onEvent),
      subscribeRoom: (roomId, since, onEvent) => api.subscribeRoom(roomId, since, onEvent),
      activity: (onEvent) => api.activity(onEvent),
    },
    version: () => api.version(),
    ready: (botCount) => api.ready(botCount),
    settings: api.settings,
    updates: api.updates,
    window: { onFullScreen: (listener) => api.onFullScreen(listener) },
    where: { choose: (choice) => api.chooseWhere(choice) },
    // Mic and playback for voice chat (#36), in the page itself; the main process allows the mic for this page only.
    audio: browserAudio(),
    // Teach a task (#261): the main process records, shows the indicator and keeps the frames until discarded.
    // Listening starts before the recording does, so a stop straight away still reaches listeners added later.
    recordScreen: async () => {
      let stopped = false;
      const listeners = new Set<() => void>();
      const off = api.teach.onStopped(() => {
        stopped = true;
        for (const l of listeners) l();
      });
      try {
        await api.teach.start();
      } catch (err) {
        off();
        throw err;
      }
      return {
        onStopped: (listener) => {
          listeners.add(listener);
          if (stopped) queueMicrotask(listener);
          return () => listeners.delete(listener);
        },
        stop: () => api.teach.stop(),
        discard: () => {
          off();
          listeners.clear();
          return api.teach.discard();
        },
      };
    },
  };
}
