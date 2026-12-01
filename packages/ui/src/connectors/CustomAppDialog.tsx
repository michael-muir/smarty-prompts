// Adding a custom app (#34): a name, then an MCP URL with optional headers, or a command with environment variables.
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import type { NewConnector } from "../../../../../server/src/types.ts";
import { type CustomForm, customProblems, customToNew, emptyCustom } from "./connector-view.ts";
import "./connectors.css";

export function CustomAppDialog({
  onAdd,
  onClose,
}: {
  /** Rejects with the gateway's reason, which the dialog shows. */
  onAdd(input: NewConnector): Promise<void>;
  onClose(): void;
}) {
  const [form, setForm] = useState<CustomForm>(emptyCustom);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const dialog = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLInputElement>(null);
  const id = useId();
  const problems = customProblems(form);
  const shown = tried ? problems : {};
  const set = (patch: Partial<CustomForm>) => setForm((f) => ({ ...f, ...patch }));
  const pairWord = form.kind === "command" ? "variable" : "header";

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
      await onAdd(customToNew(form));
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
      const focusable = [
        ...(dialog.current?.querySelectorAll<HTMLElement>(
          "input, select, button:not(:disabled):not([tabindex='-1'])",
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
        className="connector-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        onKeyDown={onKeyDown}
      >
        <div className="create-bot-header">
          <h2 id={`${id}-title`} className="create-bot-title">
            Add an app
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
          <label className="connector-form-field">
            <span className="connector-form-label">Name</span>
            <input
              ref={first}
              className="connector-input"
              value={form.name}
              maxLength={60}
              placeholder="e.g. My notes"
              aria-invalid={shown.name !== undefined}
              onChange={(e) => set({ name: e.target.value })}
            />
            {shown.name && <span className="connector-error">{shown.name}</span>}
          </label>

          <fieldset className="connector-form-field connector-kinds">
            <legend className="connector-form-label">How SmartyPrompts reaches it</legend>
            <label className="connector-check">
              <input
                type="radio"
                name={`${id}-kind`}
                checked={form.kind === "url"}
                onChange={() => set({ kind: "url" })}
              />
              An MCP URL
            </label>
            <label className="connector-check">
              <input
                type="radio"
                name={`${id}-kind`}
                checked={form.kind === "command"}
                onChange={() => set({ kind: "command" })}
              />
              A command on this computer
            </label>
          </fieldset>

          <div className="connector-form-field">
            <label className="connector-form-label" htmlFor={`${id}-target`}>
              {form.kind === "url" ? "URL" : "Command"}
            </label>
            {form.kind === "url" ? (
              <input
                id={`${id}-target`}
                className="connector-input connector-mono"
                value={form.url}
                placeholder="https://mcp.example.com/mcp"
                spellCheck={false}
                aria-invalid={shown.target !== undefined}
                onChange={(e) => set({ url: e.target.value })}
              />
            ) : (
              <input
                id={`${id}-target`}
                className="connector-input connector-mono"
                value={form.commandLine}
                placeholder="npx -y @example/mcp-server"
                spellCheck={false}
                aria-invalid={shown.target !== undefined}
                onChange={(e) => set({ commandLine: e.target.value })}
              />
            )}
            {shown.target ? (
              <span className="connector-error">{shown.target}</span>
            ) : (
              <span className="connector-hint">
                {form.kind === "url"
                  ? "If the app asks you to sign in, your browser opens for it."
                  : "It runs on this computer with your permissions. Only add commands you trust."}
              </span>
            )}
          </div>

          <div className="connector-form-field">
            <span className="connector-form-label">
              {form.kind === "url" ? "Headers (optional)" : "Environment variables (optional)"}
            </span>
            {form.pairs.map((p, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity of their own, only their place.
              <div key={i} className="connector-pair">
                <input
                  className="connector-input connector-mono"
                  aria-label={`${pairWord} ${i + 1} name`}
                  placeholder={form.kind === "url" ? "Authorization" : "API_TOKEN"}
                  value={p.name}
                  spellCheck={false}
                  onChange={(e) =>
                    set({ pairs: form.pairs.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })
                  }
                />
                <input
                  className="connector-input connector-mono"
                  type="password"
                  aria-label={`${pairWord} ${i + 1} value`}
                  placeholder="Value"
                  value={p.value}
                  onChange={(e) =>
                    set({ pairs: form.pairs.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })
                  }
                />
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Remove ${pairWord} ${i + 1}`}
                  title="Remove"
                  onClick={() => set({ pairs: form.pairs.filter((_, j) => j !== i) })}
                >
                  <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
                    <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                  </svg>
                </button>
              </div>
            ))}
            {shown.pairs && <span className="connector-error">{shown.pairs}</span>}
            <button
              type="button"
              className="button secondary small connector-add-pair"
              onClick={() => set({ pairs: [...form.pairs, { name: "", value: "" }] })}
            >
              Add a {pairWord}
            </button>
            <span className="connector-hint">Values are kept in your computer's keychain, never shown to a bot.</span>
          </div>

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
            {busy ? "Adding…" : "Add"}
          </button>
        </div>
      </div>
    </div>
  );
}
