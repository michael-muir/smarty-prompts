// Adding a bridge (issue 326): pick the app, name it, paste its tokens and say who may talk to it. The gateway checks
// the tokens with the app before it keeps anything, so Add waits for that and shows its answer.
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import type { NewBridge } from "../../../contracts/src/index.ts";
import "../connectors/connectors.css";
import {
  APP_NAMES,
  BRIDGE_APPS,
  type BridgeForm,
  bridgeProblems,
  bridgeToNew,
  emptyBridge,
  GUIDE_NOTE,
  SECRET_FIELDS,
  TEAMS_NOTE,
  USER_ID_HINT,
} from "./bridge-view.ts";
import "./bridges.css";

export function BridgeDialog({
  onAdd,
  onClose,
}: {
  /** Rejects with the gateway's reason, which the dialog shows. */
  onAdd(input: NewBridge): Promise<void>;
  onClose(): void;
}) {
  const [form, setForm] = useState<BridgeForm>(emptyBridge);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const dialog = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLInputElement>(null);
  const id = useId();
  const problems = bridgeProblems(form);
  const shown = tried ? problems : {};
  const set = (patch: Partial<BridgeForm>) => setForm((f) => ({ ...f, ...patch }));

  useEffect(() => {
    first.current?.focus();
  }, []);

  const add = async () => {
    if (busy) return;
    setTried(true);
    if (Object.keys(problems).length > 0) return;
    setBusy(true);
    setError(undefined);
    try {
      await onAdd(bridgeToNew(form));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      if (!busy) onClose();
    } else if (e.key === "Tab") {
      // Focus stays inside: Tab from the last control goes back to the first, and the other way round.
      const focusable = [
        ...(dialog.current?.querySelectorAll<HTMLElement>(
          "input:not([type='radio']), input[type='radio']:checked, textarea, button:not(:disabled):not([tabindex='-1'])",
        ) ?? []),
      ];
      const head = focusable[0];
      const last = focusable.at(-1);
      if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        head?.focus();
      } else if (e.shiftKey && document.activeElement === head) {
        e.preventDefault();
        last?.focus();
      }
    }
  };

  return (
    <div className="dialog-scrim">
      <div
        ref={dialog}
        className="connector-dialog bridge-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        onKeyDown={onKeyDown}
      >
        <div className="create-bot-header">
          <h2 id={`${id}-title`} className="create-bot-title">
            Add a bridge
          </h2>
          <button
            type="button"
            className="icon-button"
            aria-label="Close"
            title="Close"
            disabled={busy}
            onClick={onClose}
          >
            <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        <form
          className="connector-body"
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <fieldset className="connector-form-field connector-kinds">
            <legend className="connector-form-label">App</legend>
            {BRIDGE_APPS.map((k) => (
              <label key={k} className="connector-check">
                <input
                  type="radio"
                  name={`${id}-kind`}
                  value={k}
                  checked={form.kind === k}
                  onChange={() => set({ kind: k })}
                />
                {APP_NAMES[k]}
              </label>
            ))}
          </fieldset>

          {form.kind === "teams" && (
            <p className="bridge-note" role="note">
              {TEAMS_NOTE}
            </p>
          )}

          <label className="connector-form-field">
            <span className="connector-form-label">Name</span>
            <input
              ref={first}
              className="connector-input"
              value={form.name}
              placeholder={`${APP_NAMES[form.kind]} at work`}
              autoComplete="off"
              aria-invalid={shown.name !== undefined || undefined}
              onChange={(e) => set({ name: e.target.value })}
            />
            {shown.name && <span className="connector-error">{shown.name}</span>}
          </label>

          {SECRET_FIELDS[form.kind].map((f) => (
            <label key={`${form.kind}-${f.name}`} className="connector-form-field">
              <span className="connector-form-label">{f.label}</span>
              <input
                className={f.plain ? "connector-input connector-mono" : "connector-input"}
                type={f.plain ? "text" : "password"}
                value={form.secrets[f.name] ?? ""}
                placeholder={f.placeholder ?? (f.optional ? "Optional" : undefined)}
                autoComplete={f.plain ? "off" : "new-password"}
                spellCheck={false}
                aria-invalid={shown[f.name] !== undefined || undefined}
                onChange={(e) => set({ secrets: { ...form.secrets, [f.name]: e.target.value } })}
              />
              {shown[f.name] && <span className="connector-error">{shown[f.name]}</span>}
            </label>
          ))}

          <label className="connector-form-field">
            <span className="connector-form-label">People allowed</span>
            <textarea
              className="connector-input connector-mono bridge-allow-input"
              value={form.allow}
              rows={2}
              spellCheck={false}
              aria-invalid={shown.allow !== undefined || undefined}
              aria-describedby={`${id}-allow-hint`}
              onChange={(e) => set({ allow: e.target.value })}
            />
            {shown.allow && <span className="connector-error">{shown.allow}</span>}
            <span id={`${id}-allow-hint`} className="connector-hint">
              {USER_ID_HINT[form.kind]} Separate them with commas or new lines. Messages from anyone else are ignored
              before a bot sees them.
            </span>
          </label>

          <span className="connector-hint">
            Tokens are kept in the secret store, never shown to a bot. {GUIDE_NOTE}
          </span>

          {error && (
            <p className="confirm-error" role="alert">
              {error}
            </p>
          )}
          <button type="submit" hidden tabIndex={-1} />
        </form>
        <div className="create-bot-actions">
          <button type="button" className="button secondary" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="button primary" disabled={busy} onClick={() => void add()}>
            {busy ? "Checking…" : "Add"}
          </button>
        </div>
      </div>
    </div>
  );
}
