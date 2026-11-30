// Linux behavior.
import type { Platform } from "./types.ts";

export const linux: Platform = {
  quitWhenAllWindowsClosed: true,
  reopenOnActivate: false,
  titleBar: "default",
  menuBar: "auto-hide",
};
