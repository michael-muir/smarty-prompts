// Globals the preload adds to the renderer.
import type { DesktopApi } from "../../../app/src/shared/ipc.ts";

declare global {
  interface Window {
    desktop: DesktopApi;
  }
}
