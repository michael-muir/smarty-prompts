// UI entry: an app shell calls startUi with its platform, and the app mounts.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type { Platform } from "../../contracts/src/platform.ts";
import { App } from "./App.tsx";
import { setPlatform } from "./platform.ts";
import "./styles.css";

export function startUi(platform: Platform): void {
  setPlatform(platform);

  // macOS's window has no title bar (issue 117): the styles make room for its buttons and say where it can be dragged.
  if (navigator.platform.startsWith("Mac")) {
    document.documentElement.dataset.platform = "mac";
    // In full screen the window's buttons are gone, and so is the room kept for them.
    platform.window?.onFullScreen((fullScreen) => {
      if (fullScreen) document.documentElement.dataset.fullscreen = "";
      else delete document.documentElement.dataset.fullscreen;
    });
  }

  const root = document.getElementById("root");
  if (!root) throw new Error("index.html has no #root element");
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
