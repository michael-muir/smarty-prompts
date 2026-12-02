// Settings › Voice (#36): the speech provider, where the local engines run and whether they answer, the hosted
// provider's key (never shown back), and how to start the local engines.
import { type FormEvent, useEffect, useRef, useState } from "react";
import type { VoiceCheck, VoiceSettingsView } from "../../../client/src/gateway-client.ts";
import { call } from "../gateway.ts";
import { Row, Section, Select } from "./controls.tsx";

const PROVIDERS = [
  { value: "local", label: "On this computer" },
  { value: "openai", label: "OpenAI" },
] as const;

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function VoicePage() {
  const [settings, setSettings] = useState<VoiceSettingsView>();
  const [problem, setProblem] = useState<string>();
  const mounted = useRef(true);
  const reload = () =>
    call("voiceSettings").then(
      (s) => mounted.current && setSettings(s),
      (err: unknown) => mounted.current && setProblem(message(err)),
    );
  // biome-ignore lint/correctness/useExhaustiveDependencies: read once when the page opens.
  useEffect(() => {
    mounted.current = true;
    void reload();
    return () => {
      mounted.current = false;
    };
  }, []);

  const save = async (change: { provider?: "local" | "openai"; whisperUrl?: string; piperUrl?: string }) => {
    setProblem(undefined);
    try {
      await call("setVoiceSettings", change);
      await reload();
    } catch (err) {
      if (mounted.current) setProblem(message(err));
    }
  };

  if (!settings) {
    return problem ? (
      <p className="settings-note" role="status" data-tone="error">
        {problem}
      </p>
    ) : null;
  }
  return (
    <>
      <Section title="Speech">
        <Row
          label="Speech provider"
          description={
            settings.openai.configured
              ? "Where speech is turned into text and back."
              : "Where speech is turned into text and back. OpenAI needs its key first (below)."
          }
          htmlFor="voice-provider"
        >
          <Select
            id="voice-provider"
            value={settings.provider}
            options={settings.openai.configured ? PROVIDERS : PROVIDERS.filter((p) => p.value === "local")}
            onChange={(provider) => void save({ provider })}
          />
        </Row>
      </Section>
      <LocalEngines settings={settings} onSave={save} />
      <OpenAIKey configured={settings.openai.configured} onChanged={() => void reload()} />
      {problem && (
        <p className="settings-note" role="status" data-tone="error">
          {problem}
        </p>
      )}
    </>
  );
}

function LocalEngines({
  settings,
  onSave,
}: {
  settings: VoiceSettingsView;
  onSave(change: { whisperUrl?: string; piperUrl?: string }): Promise<void>;
}) {
  const [whisper, setWhisper] = useState(settings.whisperUrl);
  const [piper, setPiper] = useState(settings.piperUrl);
  const [check, setCheck] = useState<VoiceCheck>();
  const [checking, setChecking] = useState(false);
  useEffect(() => setWhisper(settings.whisperUrl), [settings.whisperUrl]);
  useEffect(() => setPiper(settings.piperUrl), [settings.piperUrl]);

  const commit = (key: "whisperUrl" | "piperUrl", value: string) => {
    const v = value.trim();
    if (v && v !== settings[key]) void onSave({ [key]: v });
  };
  const runCheck = async () => {
    setChecking(true);
    try {
      setCheck(await call("checkVoice", { whisperUrl: whisper.trim(), piperUrl: piper.trim() }));
    } catch (err) {
      setCheck({ whisper: { ok: false, error: message(err) }, piper: { ok: false, error: message(err) } });
    } finally {
      setChecking(false);
    }
  };
  const state = (c: VoiceCheck["whisper"] | undefined) =>
    c === undefined ? undefined : c.ok ? "Answering" : `Not answering: ${c.error}`;

  return (
    <Section title="On this computer">
      <Row
        label="Speech to text (whisper.cpp)"
        description={state(check?.whisper) ?? "Start it with: whisper-server -m <model> --host 127.0.0.1 --port 8080"}
        htmlFor="voice-whisper"
      >
        <input
          id="voice-whisper"
          className="settings-input"
          type="url"
          spellCheck={false}
          value={whisper}
          onChange={(e) => setWhisper(e.target.value)}
          onBlur={() => commit("whisperUrl", whisper)}
          onKeyDown={(e) => e.key === "Enter" && commit("whisperUrl", whisper)}
        />
      </Row>
      <Row
        label="Text to speech (Piper)"
        description={state(check?.piper) ?? "Start it with: python3 -m piper.http_server -m <voice> --port 5000"}
        htmlFor="voice-piper"
      >
        <input
          id="voice-piper"
          className="settings-input"
          type="url"
          spellCheck={false}
          value={piper}
          onChange={(e) => setPiper(e.target.value)}
          onBlur={() => commit("piperUrl", piper)}
          onKeyDown={(e) => e.key === "Enter" && commit("piperUrl", piper)}
        />
      </Row>
      <Row label="Check both engines" description="Asks each one whether it's running at its address.">
        <button type="button" className="button small" disabled={checking} onClick={() => void runCheck()}>
          {checking ? "Checking…" : "Check"}
        </button>
      </Row>
    </Section>
  );
}

function OpenAIKey({ configured, onChanged }: { configured: boolean; onChanged(): void }) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setProblem(undefined);
    try {
      await work();
      setKey("");
      onChanged();
    } catch (err) {
      setProblem(message(err));
    } finally {
      setBusy(false);
    }
  };
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (key.trim()) void act(() => call("setVoiceKey", key.trim()));
  };
  return (
    <Section title="OpenAI (optional)">
      <Row
        label="OpenAI key"
        description={
          configured
            ? "Saved. Speech can go to OpenAI when you pick it above."
            : "Only needed to use OpenAI's voices. Kept in this computer's keychain, never shown again."
        }
        htmlFor="voice-openai-key"
      >
        {configured ? (
          <button
            type="button"
            className="button small"
            disabled={busy}
            onClick={() => void act(() => call("removeVoiceKey"))}
          >
            Remove
          </button>
        ) : (
          <form className="settings-inline" onSubmit={onSubmit}>
            <input
              id="voice-openai-key"
              className="settings-input"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder="Paste your key"
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
            <button type="submit" className="button primary small" disabled={busy || !key.trim()}>
              Save
            </button>
          </form>
        )}
      </Row>
      {problem && (
        <p className="settings-note" role="status" data-tone="error">
          {problem}
        </p>
      )}
    </Section>
  );
}
