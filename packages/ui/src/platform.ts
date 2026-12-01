// The app shell the UI runs in. The shell sets it once, before the first render (see startUi in main.tsx).
import type { Platform } from "../../contracts/src/platform.ts";

let current: Platform | undefined;

export function setPlatform(p: Platform): void {
  current = p;
}

export function platform(): Platform {
  if (!current) throw new Error("No platform: the app shell must call startUi before the UI renders.");
  return current;
}
