// Settings › Computer (issue 29): what bots' computers are (containers or plain folders), and how long an idle one
// waits before it sleeps, as in the reference (reference/screens/23-settings-Computer.png).
import { useEffect, useRef, useState } from "react";
import type { ComputerSettings, ComputerStatus } from "../../../../../server/src/types.ts";
import { call } from "../gateway.ts";
import {
  computerDescription,
  computerLabel,
  SLEEP_OPTIONS,
  type SleepValue,
  sleepMinutes,
  sleepValue,
} from "./computer-settings.ts";
import { Row, Section, Select } from "./controls.tsx";

export function ComputerPage() {
  const [computer, setComputer] = useState<ComputerStatus | "loading" | "unknown">("loading");
  const [settings, setSettings] = useState<ComputerSettings>();
  const [problem, setProblem] = useState<string>();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    let live = true;
    call("computerStatus").then(
      (status) => live && setComputer(status),
      () => live && setComputer("unknown"),
    );
    call("computerSettings").then(
      (s) => live && setSettings(s),
      (err: unknown) => live && setProblem(err instanceof Error ? err.message : String(err)),
    );
    return () => {
      live = false;
    };
  }, []);

  const change = (value: SleepValue) => {
    setProblem(undefined);
    call("setComputerSettings", { sleepAfterMinutes: sleepMinutes(value) }).then(
      (s) => mounted.current && setSettings(s),
      (err: unknown) => {
        if (mounted.current) setProblem(err instanceof Error ? err.message : String(err));
        else console.warn("Couldn't save the sleep setting:", err);
      },
    );
  };

  return (
    <Section title="Bot's computer">
      <Row label="Bot computers" description={computerDescription(computer)}>
        <span className="settings-value">{computerLabel(computer)}</span>
      </Row>
      {typeof computer !== "string" && computer.mode === "container" && settings && (
        <Row
          label="Put computers to sleep after"
          description="An idle computer sleeps to save memory. It wakes, with everything as it was, on the bot's next message."
          htmlFor="setting-sleep"
        >
          <Select
            id="setting-sleep"
            value={sleepValue(settings.sleepAfterMinutes)}
            options={SLEEP_OPTIONS}
            onChange={change}
          />
        </Row>
      )}
      {problem && (
        <p className="settings-note" role="status" data-tone="error">
          {problem}
        </p>
      )}
    </Section>
  );
}
