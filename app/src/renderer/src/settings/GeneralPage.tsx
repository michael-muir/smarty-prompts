// Settings › General: appearance and typing, the one system option that needs a restart, and what bots run on.
import { useEffect, useState } from "react";
import type { ComputerStatus } from "../../../../../server/src/types.ts";
import type { AppSettings, ThemeSetting } from "../../../shared/settings.ts";
import { call } from "../gateway.ts";
import { Row, Section, Select, Switch } from "./controls.tsx";

const THEMES = [
  { value: "system", label: "Follow System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
] as const satisfies readonly { value: ThemeSetting; label: string }[];

export function GeneralPage({
  settings,
  onChange,
}: {
  settings: AppSettings;
  onChange(patch: Partial<AppSettings>): void;
}) {
  const sendKey = navigator.platform.startsWith("Mac") ? "⌘+Enter" : "Ctrl+Enter";
  const [computer, setComputer] = useState<ComputerStatus | "loading" | "unknown">("loading");
  useEffect(() => {
    let live = true;
    call("computerStatus").then(
      (status) => live && setComputer(status),
      () => live && setComputer("unknown"),
    );
    return () => {
      live = false;
    };
  }, []);
  return (
    <>
      <Section title="Appearance">
        <Row label="Theme" htmlFor="setting-theme">
          <Select
            id="setting-theme"
            value={settings.theme}
            options={THEMES}
            onChange={(theme) => onChange({ theme })}
          />
        </Row>
        <Row label="Check spelling while typing" htmlFor="setting-spellcheck">
          <Switch
            id="setting-spellcheck"
            checked={settings.spellcheck}
            onChange={(spellcheck) => onChange({ spellcheck })}
          />
        </Row>
        <Row
          label={`Send with ${sendKey}`}
          description={`Press ${sendKey} to send your message. Enter starts a new line.`}
          htmlFor="setting-send"
        >
          <Switch
            id="setting-send"
            checked={settings.sendWithCtrlEnter}
            onChange={(sendWithCtrlEnter) => onChange({ sendWithCtrlEnter })}
          />
        </Row>
      </Section>
      <Section title="System">
        <Row label="Use hardware acceleration" description="Applies after restarting the app." htmlFor="setting-gpu">
          <Switch
            id="setting-gpu"
            checked={settings.hardwareAcceleration}
            onChange={(hardwareAcceleration) => onChange({ hardwareAcceleration })}
          />
        </Row>
        <Row label="Bot computers" description={computerDescription(computer)}>
          <span className="settings-value">{computerLabel(computer)}</span>
        </Row>
      </Section>
    </>
  );
}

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
  if (status.mode === "container") {
    // Until issues 101 and 102 move them in, the CLI-based providers still run on this computer.
    return "Each bot gets its own Linux container. Bots on API and local models run their commands there; Claude, Codex and Cursor bots still run on this computer for now.";
  }
  if (status.chosen) return "Bots work in a folder on this computer.";
  return `Bots work in a folder on this computer: ${status.reason}. Install Docker or Podman for a container per bot.`;
}
