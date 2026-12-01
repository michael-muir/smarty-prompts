// Settings › Updates (issue 134): automatic updates on or off, the version with how its updates stand, and the button
// that checks, restarts to install, or (macOS) opens the download.

import { useEffect, useState } from "react";
import type { AppSettings } from "../../../contracts/src/settings.ts";
import { UPDATE_BUTTON_LABEL, type UpdateStatus, updateButton, updateText } from "../../../contracts/src/updates.ts";
import { platform } from "../platform.ts";
import { Row, Section, Switch } from "./controls.tsx";
import { versionText } from "./settings-state.ts";

/** A cloud with a down arrow, as in the reference's Updates item; the sidebar's update button uses it too. */
export const UPDATE_ICON = (
  <path
    d="M4.5 11.5H4a3 3 0 01-.4-6 4.5 4.5 0 018.6 1A2.5 2.5 0 0112 11.5h-.5M8 7.5v6M6 11.5l2 2 2-2"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.3"
    strokeLinecap="round"
    strokeLinejoin="round"
  />
);

export function UpdatesPage({
  settings,
  version,
  status,
  onChange,
  onRestart,
}: {
  settings: AppSettings;
  version: string | null | undefined;
  status: UpdateStatus;
  onChange(patch: Partial<AppSettings>): void;
  /** Restart to Update: the app asks first if bots are working (issue 136). Rejects with a message to show. */
  onRestart(): Promise<void>;
}) {
  const [error, setError] = useState<string>();
  // "Checked 5 min ago" moves on while the page is open.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  // A new status replaces an old failure to start a check or an install.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on each new status, by design.
  useEffect(() => setError(undefined), [status]);
  const button = updateButton(status);
  const off = status.state === "off";

  const act = () => {
    setError(undefined);
    if (button === "restart") {
      onRestart().catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
      return;
    }
    const updates = platform().updates;
    if (!updates) return;
    const run = button === "check" ? updates.check() : updates.install();
    run.catch((err: unknown) => {
      console.warn("Update action failed:", err);
      setError(button === "check" ? "Couldn't start a check. Try again in a moment." : "Couldn't start the update.");
    });
  };

  return (
    <Section title="SmartyPrompts updates">
      <Row
        label="Automatic Updates"
        description="Download new versions in the background. One that's downloaded installs when you quit."
        htmlFor="setting-auto-update"
      >
        <Switch
          id="setting-auto-update"
          checked={settings.autoUpdate && !off}
          disabled={off}
          onChange={(autoUpdate) => onChange({ autoUpdate })}
        />
      </Row>
      <Row
        label={`Version ${versionText(version)}`}
        description={<span role="status">{error ?? updateText(status, now)}</span>}
      >
        {button && (
          <button
            type="button"
            className={button === "check" ? "button secondary small" : "button primary small"}
            onClick={act}
          >
            {UPDATE_BUTTON_LABEL[button]}
          </button>
        )}
      </Row>
    </Section>
  );
}
