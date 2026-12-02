// The desktop Platform: the UI's gateway, settings, updates and window, all through the preload's window.desktop.
import type { Platform } from "../../../packages/contracts/src/platform.ts";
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
  };
}
