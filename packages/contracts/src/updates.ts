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

/** The sidebar button while an update downloads (with its progress ring) or waits; undefined otherwise. */
export function sidebarUpdate(status: UpdateStatus): { label: string; percent?: number } | undefined {
  if (status.state === "downloading") {
    const percent = Math.floor(clampPercent(status.percent));
    return { label: `Downloading update ${status.version}: ${percent}%`, percent };
  }
  if (status.state === "ready") return { label: `Update ready: version ${status.version}` };
  if (status.state === "available") return { label: `New version out: ${status.version}` };
  return undefined;
}

/** The small pill above the composer (#136): what it says, its progress, and its button. */
export interface UpdatePill {
  /**
   * What hiding it hides: this step of this version. Hiding the download still shows "Update ready" once, the moment
   * there's something to do; a new version shows again.
   */
  key: string;
  /** Announced when it changes; the percentage is shown after it but not announced, which would chatter. */
  text: string;
  percent?: number;
  action?: { kind: "restart" | "download"; label: string };
}

/** The pill for this status, unless the user hid it (`hidden` holds the keys of the pills they hid). */
export function updatePill(status: UpdateStatus, hidden: ReadonlySet<string>): UpdatePill | undefined {
  const pill = pillFor(status);
  return pill && !hidden.has(pill.key) ? pill : undefined;
}

function pillFor(status: UpdateStatus): UpdatePill | undefined {
  switch (status.state) {
    case "downloading": {
      const percent = Math.floor(clampPercent(status.percent));
      return { key: `downloading:${status.version}`, text: "Updating", percent };
    }
    case "ready":
      return {
        key: `ready:${status.version}`,
        text: "Update ready",
        action: { kind: "restart", label: "Restart" },
      };
    case "available":
      return {
        key: `available:${status.version}`,
        text: "Update out",
        action: { kind: "download", label: "Download" },
      };
    default:
      return undefined;
  }
}

/** What Restart's confirmation says when bots are working; undefined when none are, so it restarts at once. */
export function restartWarning(working: readonly string[]): string | undefined {
  if (working.length === 0) return undefined;
  if (working.length === 1) return `${working[0]} is still working. Restarting stops it; it can resume afterwards.`;
  const who = working.length === 2 ? `${working[0]} and ${working[1]}` : `${working.length} bots`;
  return `${who} are still working. Restarting stops them; they can resume afterwards.`;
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
