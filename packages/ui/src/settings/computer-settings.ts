// The Computer settings page's choices and labels (issue 29), apart from React so they can be tested.
import type { ComputerSettings, ComputerStatus } from "../../../../../server/src/types.ts";

type Sleep = ComputerSettings["sleepAfterMinutes"];

/** The choices, as the select shows them; "never" stands for null. */
export const SLEEP_OPTIONS = [
  { value: "15", label: "15 minutes" },
  { value: "30", label: "30 minutes" },
  { value: "60", label: "1 hour" },
  { value: "240", label: "4 hours" },
  { value: "never", label: "Never" },
] as const;
export type SleepValue = (typeof SLEEP_OPTIONS)[number]["value"];

export const sleepValue = (minutes: Sleep): SleepValue =>
  minutes === null ? "never" : (String(minutes) as SleepValue);
export const sleepMinutes = (value: SleepValue): Sleep =>
  value === "never" ? null : (Number(value) as Exclude<Sleep, null>);

/** What bots run on, in a word or two. */
export function computerLabel(status: ComputerStatus | "loading" | "unknown"): string {
  if (status === "loading") return "Checking…";
  if (status === "unknown") return "Unknown";
  if (status.mode === "folder") return "Plain folders";
  return `Containers (${status.runtime === "podman" ? "Podman" : "Docker"})`;
}

/** The line under it: what that means for the bots, and for folders, why. */
export function computerDescription(status: ComputerStatus | "loading" | "unknown"): string | undefined {
  if (typeof status === "string") return undefined;
  if (status.mode === "container") return "Each bot gets its own Linux container and runs its commands there.";
  if (status.chosen) return "Bots work in a folder on this computer.";
  return `Bots work in a folder on this computer: ${status.reason}. Install Docker or Podman for a container per bot.`;
}
