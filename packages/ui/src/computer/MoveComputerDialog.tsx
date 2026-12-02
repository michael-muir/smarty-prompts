// Moving a bot's computer to another provider (issue 170): pick one, confirm ("Files move to …"), and wait. The
// gateway's reasons (no key, the bot is working, the move failed) are shown in its own words.
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import type { SandboxOptionView } from "../../../client/src/gateway-client.ts";
import { call } from "../gateway.ts";
import { canMoveTo, labelOf, moveText } from "./sandbox-choice.ts";
import "./computer.css";

export function MoveComputerDialog({
  botId,
  botName,
  current,
  options,
  onMoved,
  onClose,
}: {
  botId: string;
  botName: string;
  current: string | undefined;
  options: readonly SandboxOptionView[];
  onMoved(provider: string): void;
  onClose(): void;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  const id = useId();
  const [picked, setPicked] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  // biome-ignore lint/correctness/useExhaustiveDependencies: focus moves when the step changes.
  useEffect(() => {
    dialog.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  }, [picked]);

  const move = async () => {
    if (!picked) return;
    setBusy(true);
    setError(undefined);
    try {
      onMoved(await call("setBotSandbox", botId, picked));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      // Mid-move, closing would hide the outcome, and the gateway would stop the move halfway.
      if (busy) return;
      if (picked) setPicked(undefined);
      else onClose();
    } else if (e.key === "Tab") {
      const buttons = [...(dialog.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
      const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
      e.preventDefault();
      buttons[(at + (e.shiftKey ? -1 : 1) + buttons.length) % buttons.length]?.focus();
    }
  };

  const target = labelOf(options, picked);
  return (
    <div className="dialog-scrim">
      <div
        ref={dialog}
        className="confirm-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-text`}
        onKeyDown={onKeyDown}
      >
        <h2 id={`${id}-title`} className="confirm-title">
          {picked ? `Move ${botName}'s computer?` : `Where ${botName}'s computer runs`}
        </h2>
        {picked ? (
          <p id={`${id}-text`} className="confirm-text">
            {moveText(target)}
          </p>
        ) : (
          <div id={`${id}-text`} className="sandbox-options">
            {options.map((o) => {
              const can = canMoveTo(o, current);
              return (
                <button
                  key={o.id}
                  type="button"
                  className="sandbox-option"
                  disabled={!can.ok}
                  aria-current={o.id === current ? "true" : undefined}
                  onClick={() => setPicked(o.id)}
                >
                  <span className="sandbox-option-name">{o.label}</span>
                  {!can.ok && <span className="sandbox-option-note">{can.why}</span>}
                </button>
              );
            })}
          </div>
        )}
        {error && (
          <p className="confirm-error" role="alert">
            {error}
          </p>
        )}
        <div className="confirm-actions">
          <button
            type="button"
            className="button secondary"
            disabled={busy}
            onClick={() => (picked ? setPicked(undefined) : onClose())}
          >
            {picked ? "Back" : "Cancel"}
          </button>
          {picked && (
            <button type="button" className="button primary" disabled={busy} onClick={() => void move()}>
              {busy ? "Moving…" : "Move"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
