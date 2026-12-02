// The desktop Platform: the UI's gateway, settings, updates and window, all through the preload's window.desktop.
import type { Platform } from "../../../packages/contracts/src/platform.ts";
import { browserAudio } from "../../../packages/ui/src/voice/audio.ts";
import type { DesktopApi } from "../shared/ipc.ts";

export function desktopPlatform(api: DesktopApi): Platform {
  return {
    kind: "desktop",
    gateway: {
      call: (name, ...args) => api.call(name, ...args),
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
    recordScreen: async () => {
      await api.teach.start();
      return {
        onStopped: (listener) => api.teach.onStopped(listener),
        stop: () => api.teach.stop(),
        discard: () => api.teach.discard(),
      };
    },
  };
}
