// Picks the Platform for the OS the app runs on. Other systems get the Linux behavior.
import { linux } from "./linux.ts";
import { mac } from "./mac.ts";
import type { Platform } from "./types.ts";
import { windows } from "./win.ts";

export type { Platform };

export function platformFor(os: NodeJS.Platform = process.platform): Platform {
  if (os === "win32") return windows;
  if (os === "darwin") return mac;
  return linux;
}

/**
 * The window options for the platform's frame. macOS: no title bar, its buttons over the sidebar rail. The position
 * lines up with the page's tokens: inside --size-sidebar (88 px) and above the rail's first button, which
 * --size-titlebar (28 px) moves down (tokens.css). Change them together.
 */
export function frameOptions(p: Platform): {
  titleBarStyle?: "hiddenInset";
  trafficLightPosition?: { x: number; y: number };
} {
  return p.titleBar === "hidden-inset" ? { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 22, y: 16 } } : {};
}
