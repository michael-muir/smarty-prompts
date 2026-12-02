// Settings › Computer (issue 29): what bots' computers are (containers or plain folders), and how long an idle one
// waits before it sleeps, as in the reference (reference/screens/23-settings-Computer.png).
import { type FormEvent, useEffect, useRef, useState } from "react";
import type { SandboxList, SandboxOptionView } from "../../../client/src/gateway-client.ts";
import type { ComputerSettings, ComputerStatus, LocalExecution, LocalStatus } from "../../../contracts/src/index.ts";
import { keyState } from "../computer/sandbox-choice.ts";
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
import { connectionLabel, EXECUTION_DESCRIPTION, EXECUTION_OPTIONS } from "./permissions.ts";

export function ComputerPage() {
  return (
    <>
      <YourComputer />
      <BotsComputer />
      <WhereComputersRun />
    </>
  );
}

/** This computer: whether its helper is connected, and whether bots may act on it at all (issue 31). */
function YourComputer() {
  const [status, setStatus] = useState<LocalStatus | "loading" | "unknown">("loading");
  const [execution, setExecution] = useState<LocalExecution>();
  const [problem, setProblem] = useState<string>();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    call("localStatus").then(
      (s) => mounted.current && setStatus(s),
      () => mounted.current && setStatus("unknown"),
    );
    call("localGrants").then(
      (g) => mounted.current && setExecution(g.execution),
      (err: unknown) => mounted.current && setProblem(err instanceof Error ? err.message : String(err)),
    );
    return () => {
      mounted.current = false;
    };
  }, []);

  const change = (value: LocalExecution) => {
    setProblem(undefined);
    call("setLocalExecution", value).then(
      (g) => mounted.current && setExecution(g.execution),
      (err: unknown) => mounted.current && setProblem(err instanceof Error ? err.message : String(err)),
    );
  };

  return (
    <Section title="Your computer">
      <Row label="This computer">
        <span className="settings-value">{connectionLabel(status)}</span>
      </Row>
      {execution && (
        <Row label="Execution on this computer" description={EXECUTION_DESCRIPTION} htmlFor="setting-execution">
          <Select id="setting-execution" value={execution} options={EXECUTION_OPTIONS} onChange={change} />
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

function BotsComputer() {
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

/** Where bots' computers can run, and the cloud vendors' keys (issue 170). Shown when the gateway offers a choice. */
function WhereComputersRun() {
  const [list, setList] = useState<SandboxList>();
  const [problem, setProblem] = useState<string>();
  const mounted = useRef(true);
  const reload = () =>
    call("sandboxes").then(
      (l) => mounted.current && l && Array.isArray(l.providers) && setList(l),
      () => undefined, // no choice of sandboxes here: the section stays hidden
    );
  // biome-ignore lint/correctness/useExhaustiveDependencies: read once when the page opens.
  useEffect(() => {
    mounted.current = true;
    void reload();
    return () => {
      mounted.current = false;
    };
  }, []);
  if (!list) return null;
  const act = async (work: () => Promise<unknown>) => {
    setProblem(undefined);
    try {
      await work();
      await reload();
    } catch (err) {
      if (mounted.current) setProblem(err instanceof Error ? err.message : String(err));
    }
  };
  return (
    <Section title="Where bots' computers run">
      {list.providers.map((o) => (
        <SandboxRow
          key={o.id}
          option={o}
          isDefault={o.id === list.default}
          onSave={(key) => act(() => call("setSandboxKey", o.id, key))}
          onRemove={() => act(() => call("removeSandboxKey", o.id))}
        />
      ))}
      <Row
        label="Each bot's computer"
        description="Move a bot from its panel: Computer › Runs on › Move. Its files go with it."
      />
      {problem && (
        <p className="settings-note" role="status" data-tone="error">
          {problem}
        </p>
      )}
    </Section>
  );
}

function SandboxRow({
  option,
  isDefault,
  onSave,
  onRemove,
}: {
  option: SandboxOptionView;
  isDefault: boolean;
  onSave(key: string): Promise<void>;
  onRemove(): Promise<void>;
}) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
      setKey("");
    } finally {
      setBusy(false);
    }
  };
  const inputId = `sandbox-key-${option.id}`;
  const description = [isDefault ? "Default" : "", keyState(option)].filter(Boolean).join(" · ") || undefined;
  return (
    <Row
      label={option.label}
      description={description}
      {...(option.needsKey && !option.hasKey ? { htmlFor: inputId } : {})}
    >
      {option.needsKey &&
        (option.hasKey ? (
          <button type="button" className="button small" disabled={busy} onClick={() => void run(onRemove)}>
            Remove key
          </button>
        ) : (
          <form
            className="settings-inline"
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              if (key.trim()) void run(() => onSave(key.trim()));
            }}
          >
            <input
              id={inputId}
              className="settings-input"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder="Paste its API key"
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
            <button type="submit" className="button primary small" disabled={busy || !key.trim()}>
              Save
            </button>
          </form>
        ))}
    </Row>
  );
}
