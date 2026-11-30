// What the app knows about its updates (#134), and what the Updates page and the sidebar say about it. Pure, shared
// by main (which keeps the status) and the renderer (which shows it).

export type UpdateStatus =
  /** A development build, turned off by SMARTY_NO_UPDATES, or a .deb/.rpm install that its package manager updates. */
  | { state: "off"; why: OffReason }
  /** Not checked yet. */
  | { state: "idle" }
  | { state: "checking" }
  | { state: "current"; checkedAt: number }
  | { state: "downloading"; version: string; percent: number }
  /** Downloaded: installs on quit, or now with Restart. */
  | { state: "ready"; version: string }
  /** macOS, which can't install an unsigned update itself (#119): a newer release is out at `url`. */
  | { state: "available"; version: string; url: string }
  | { state: "failed"; checkedAt: number };

export type OffReason = "dev" | "disabled" | "package";

export type UpdateButton = "check" | "restart" | "download";

/** The status line under the version. */
export function updateText(status: UpdateStatus, now: number): string {
  switch (status.state) {
    case "off":
      return OFF_TEXT[status.why];
    case "idle":
      return "Not checked yet.";
    case "checking":
      return "Checking for updates…";
    case "current":
      return `You're up to date (checked ${checkedAgo(status.checkedAt, now)}).`;
    case "downloading":
      return `Downloading version ${status.version} (${Math.floor(clampPercent(status.percent))}%)…`;
    case "ready":
      return `Version ${status.version} is ready. Restart to install it.`;
    case "available":
      return `Version ${status.version} is out.`;
    case "failed":
      return `Couldn't check for updates (${checkedAgo(status.checkedAt, now)}). Try again later.`;
  }
}

/** The page's button, or none while it's busy or updates are off. */
export function updateButton(status: UpdateStatus): UpdateButton | undefined {
  switch (status.state) {
    case "idle":
    case "current":
    case "failed":
      return "check";
    case "ready":
      return "restart";
    case "available":
      return "download";
    default:
      return undefined;
  }
}

const OFF_TEXT: Record<OffReason, string> = {
  dev: "Updates are off in development builds.",
  disabled: "Updates are turned off on this computer.",
  package: "Your system's package manager keeps this app up to date.",
};

export const UPDATE_BUTTON_LABEL: Record<UpdateButton, string> = {
  check: "Check for Updates",
  restart: "Restart to Update",
  download: "Download",
};

/** The sidebar button's label when there's an update to act on; undefined otherwise. */
export function sidebarUpdate(status: UpdateStatus): string | undefined {
  if (status.state === "ready") return `Update ready: version ${status.version}`;
  if (status.state === "available") return `New version out: ${status.version}`;
  return undefined;
}

const clampPercent = (p: number): number => (Number.isFinite(p) ? Math.min(100, Math.max(0, p)) : 0);

function checkedAgo(at: number, now: number): string {
  const min = Math.floor((now - at) / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.floor(h / 24);
  return d === 1 ? "1 day ago" : `${d} days ago`;
}
