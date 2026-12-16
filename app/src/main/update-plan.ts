// Which kind of update each system gets, and whether a release is newer (#46), apart from Electron for tests.
import type { OffReason } from "../../../packages/contracts/src/updates.ts";

/**
 * - `auto`: download in the background and install on quit (Windows, and Linux's AppImage).
 * - `notify`: say a newer release is out and link to it (macOS, whose updater refuses unsigned apps until #119).
 * - `none`: development builds, `.deb` and `.rpm` (their package manager updates them), or updates turned off.
 */
export type UpdatePlan = "auto" | "notify" | "none";

export function updatePlan(packaged: boolean, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): UpdatePlan {
  if (!packaged || env.SMARTY_NO_UPDATES === "1") return "none";
  if (platform === "win32") return "auto";
  if (platform === "darwin") return "notify";
  if (platform === "linux") return env.APPIMAGE ? "auto" : "none";
  return "none";
}

/** Why a `none` plan has no updates, for the Updates page. */
export function offReason(packaged: boolean, env: NodeJS.ProcessEnv): OffReason {
  if (!packaged) return "dev";
  return env.SMARTY_NO_UPDATES === "1" ? "disabled" : "package";
}

/**
 * electron-updater's `quitAndInstall(isSilent, isForceRunAfter)` for a downloaded update (#403). Windows runs the
 * installer with its own progress window, so a long install over a large app isn't a silent wait; elsewhere the
 * flag means nothing to the AppImage updater, which stays silent as before. Both reopen the app afterwards.
 */
export function installArgs(platform: NodeJS.Platform): { silent: boolean; runAfter: true } {
  return { silent: platform !== "win32", runAfter: true };
}

/** How often an open app checks for a new release. */
export const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

/** Whether release tag `latest` (like "v1.2.0") is newer than `current` ("1.1.3"). Pre-releases sort before their release. */
export function isNewer(latest: string, current: string): boolean {
  const parse = (v: string) => {
    const s = v.trim().replace(/^v/i, "");
    const dash = s.indexOf("-");
    const core = dash < 0 ? s : s.slice(0, dash);
    const pre = dash < 0 ? undefined : s.slice(dash + 1);
    const nums = core.split(".").map((n) => Number.parseInt(n, 10));
    return { nums: [0, 1, 2].map((i) => (Number.isFinite(nums[i]) ? (nums[i] ?? 0) : 0)), pre };
  };
  const a = parse(latest);
  const b = parse(current);
  for (let i = 0; i < 3; i++) {
    const x = a.nums[i] ?? 0;
    const y = b.nums[i] ?? 0;
    if (x !== y) return x > y;
  }
  if (a.pre === b.pre) return false;
  if (a.pre === undefined) return true; // 1.0.0 is newer than 1.0.0-rc.1
  if (b.pre === undefined) return false;
  return a.pre.localeCompare(b.pre, undefined, { numeric: true }) > 0;
}
