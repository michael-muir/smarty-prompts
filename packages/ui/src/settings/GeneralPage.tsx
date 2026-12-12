// Settings › General: appearance and typing, where the bots run (issue 161), the one system option that needs a
// restart, and the app's version.
import { useEffect, useState } from "react";
import type { GatewaySettings } from "../../../contracts/src/index.ts";
import type { AppSettings, ThemeSetting } from "../../../contracts/src/settings.ts";
import { call } from "../gateway.ts";
import { ServerChoice } from "../onboarding/ServerChoice.tsx";
import { platform } from "../platform.ts";
import { useTeam } from "../team/team-state.ts";
import { Row, Section, Select, Switch } from "./controls.tsx";
import { canChangeGateway, versionText } from "./settings-state.ts";

const THEMES = [
  { value: "system", label: "Follow System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
] as const satisfies readonly { value: ThemeSetting; label: string }[];

/**
 * The gateway's "Resume work after a restart" switch (issue 373): read from the gateway, saved there. On a team only its
 * owner and admins can change it; everyone else sees it read-only. Hidden if the gateway has no such setting.
 */
function ResumeAfterRestart() {
  const team = useTeam();
  const editable = canChangeGateway(team);
  const [settings, setSettings] = useState<GatewaySettings>();
  const [problem, setProblem] = useState<string>();
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let live = true;
    call("gatewaySettings").then(
      (s) => live && setSettings(s),
      (err: unknown) => console.warn("Couldn't read the gateway settings:", err),
    );
    return () => {
      live = false;
    };
  }, []);
  if (!settings) return null;
  const change = (resumeAfterRestart: boolean) => {
    setProblem(undefined);
    setSaving(true);
    call("setGatewaySettings", { resumeAfterRestart })
      .then(setSettings, (err: unknown) => setProblem(err instanceof Error ? err.message : String(err)))
      .finally(() => setSaving(false));
  };
  return (
    <Row
      label="Resume work after a restart"
      description={
        problem ??
        (editable
          ? "If the app or server restarts mid-task, your bots carry on by themselves."
          : "If the server restarts mid-task, your bots carry on by themselves. Only the team's owner and admins can change this.")
      }
      htmlFor="setting-resume"
    >
      <Switch
        id="setting-resume"
        checked={settings.resumeAfterRestart}
        disabled={!editable || saving}
        onChange={change}
      />
    </Row>
  );
}

export function GeneralPage({
  settings,
  version,
  onChange,
}: {
  settings: AppSettings;
  /** Undefined while it's still being read; null if it couldn't be. */
  version: string | null | undefined;
  onChange(patch: Partial<AppSettings>): void;
}) {
  const sendKey = navigator.platform.startsWith("Mac") ? "⌘+Enter" : "Ctrl+Enter";
  const where = platform().where;
  const [changing, setChanging] = useState(false);
  const [whereError, setWhereError] = useState<string>();
  const local = settings.gateway.mode === "local";
  const [push, setPush] = useState<"on" | "no-distributor" | "off">();
  useEffect(() => {
    let live = true;
    platform()
      .push?.status()
      .then(
        (s) => live && setPush(s),
        (err: unknown) => console.warn("Couldn't read the push status", err),
      );
    return () => {
      live = false;
    };
  }, []);
  if (where && changing) {
    return (
      <div className="settings-where">
        <ServerChoice
          where={where}
          onBack={() => setChanging(false)}
          onThisComputer={() => {
            if (local) return setChanging(false);
            void where.choose({ kind: "local" }).then((r) => {
              if (!r.ok) setWhereError(r.error);
              setChanging(false);
            });
          }}
        />
      </div>
    );
  }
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
      {push && (
        <Section title="Notifications">
          <Row
            label="Notifications"
            description={
              push === "on"
                ? "Your bots tell you when they need you or have finished."
                : push === "no-distributor"
                  ? "Install a UnifiedPush app, such as ntfy, then reopen SmartyPrompts to get notifications."
                  : "This server can't send notifications to this device yet."
            }
          >
            <span className="settings-value">{push === "on" ? "On" : "Off"}</span>
          </Row>
        </Section>
      )}
      {where && (
        <Section title="Bots">
          <Row
            label="Where bots run"
            description={
              whereError ?? (local ? "This computer" : settings.gateway.mode === "server" ? settings.gateway.url : "")
            }
          >
            <button type="button" className="button secondary small" onClick={() => setChanging(true)}>
              Change
            </button>
          </Row>
          {local && (
            <Row
              label="Keep bots running after closing the app"
              description="Routines keep going. Quit and Stop Bots in the app menu stops them. From the next start."
              htmlFor="setting-keep-running"
            >
              <Switch
                id="setting-keep-running"
                checked={settings.keepRunning}
                onChange={(keepRunning) => onChange({ keepRunning })}
              />
            </Row>
          )}
        </Section>
      )}
      <Section title="System">
        <ResumeAfterRestart />
        <Row label="Use hardware acceleration" description="Applies after restarting the app." htmlFor="setting-gpu">
          <Switch
            id="setting-gpu"
            checked={settings.hardwareAcceleration}
            onChange={(hardwareAcceleration) => onChange({ hardwareAcceleration })}
          />
        </Row>
      </Section>
      <Section title="About">
        <Row label="Version">
          <span className="settings-value">{versionText(version)}</span>
        </Row>
      </Section>
    </>
  );
}
