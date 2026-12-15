// Adding a mailbox (issue 282): IMAP with an app password, or a Gmail or Outlook account already connected. The gateway
// signs in before it keeps anything, so Add waits for that and shows its answer.
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import type { MailboxKind, NewMailbox } from "../../../contracts/src/index.ts";
import "../connectors/connectors.css";
import { Select } from "../settings/controls.tsx";
import {
  accountsFor,
  emptyMailbox,
  KIND_NAMES,
  type MailAccount,
  type MailboxForm,
  mailboxProblems,
  mailboxToNew,
} from "./mailbox-view.ts";

const KINDS: readonly MailboxKind[] = ["imap", "gmail", "outlook"];

export function MailboxDialog({
  accounts: allAccounts,
  onAdd,
  onClose,
}: {
  /** Accounts a Gmail or Outlook mailbox can use (issue 289, issue 290 sign them in). */
  accounts: readonly MailAccount[];
  /** Rejects with the gateway's reason, which the dialog shows. */
  onAdd(input: NewMailbox): Promise<void>;
  onClose(): void;
}) {
  const [form, setForm] = useState<MailboxForm>(emptyMailbox);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const dialog = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLInputElement>(null);
  const id = useId();
  const problems = mailboxProblems(form);
  const shown = tried ? problems : {};
  const set = (patch: Partial<MailboxForm>) => setForm((f) => ({ ...f, ...patch }));
  const accounts = form.kind === "imap" ? [] : accountsFor(allAccounts, form.kind);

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
      await onAdd(mailboxToNew(form));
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

  const field = (
    key: "address" | "host" | "username" | "password",
    label: string,
    extra: { type?: string; placeholder?: string; autoComplete?: string } = {},
  ) => (
    <label className="connector-form-field">
      <span className="connector-form-label">{label}</span>
      <input
        ref={key === "address" ? first : undefined}
        className="connector-input"
        type={extra.type ?? "text"}
        value={form[key]}
        placeholder={extra.placeholder}
        autoComplete={extra.autoComplete ?? "off"}
        spellCheck={false}
        aria-invalid={key in shown || undefined}
        onChange={(e) => set({ [key]: e.target.value })}
      />
      {key !== "username" && shown[key] && <span className="connector-error">{shown[key]}</span>}
    </label>
  );

  return (
    <div className="dialog-scrim">
      <div
        ref={dialog}
        className="connector-dialog mailbox-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        onKeyDown={onKeyDown}
      >
        <div className="create-bot-header">
          <h2 id={`${id}-title`} className="create-bot-title">
            Add a mailbox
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
            <legend className="connector-form-label">Kind</legend>
            {KINDS.map((k) => (
              <label key={k} className="connector-check">
                <input
                  type="radio"
                  name={`${id}-kind`}
                  checked={form.kind === k}
                  onChange={() => set({ kind: k, connectorId: "" })}
                />
                {KIND_NAMES[k]}
              </label>
            ))}
          </fieldset>

          {form.kind === "imap" ? (
            <>
              {field("address", "Email address", { placeholder: "you@example.com", autoComplete: "email" })}
              <div className="mailbox-server-row">
                {field("host", "IMAP server", { placeholder: "imap.example.com" })}
                <label className="connector-form-field mailbox-port">
                  <span className="connector-form-label">Port</span>
                  <input
                    className="connector-input"
                    inputMode="numeric"
                    value={form.port}
                    aria-invalid={shown.port !== undefined || undefined}
                    onChange={(e) => set({ port: e.target.value })}
                  />
                </label>
              </div>
              {shown.port && <span className="connector-error">{shown.port}</span>}
              {field("username", "User name (if not the address)", { placeholder: "Optional" })}
              {field("password", "App password", { type: "password", autoComplete: "new-password" })}
              <div className="mailbox-server-row">
                <label className="connector-form-field">
                  <span className="connector-form-label">SMTP server (to reply)</span>
                  <input
                    className="connector-input"
                    value={form.smtpHost}
                    placeholder="Optional: smtp.example.com"
                    autoComplete="off"
                    spellCheck={false}
                    aria-invalid={shown.smtpHost !== undefined || undefined}
                    aria-describedby={`${id}-smtp-hint`}
                    onChange={(e) => set({ smtpHost: e.target.value })}
                  />
                  {shown.smtpHost && <span className="connector-error">{shown.smtpHost}</span>}
                </label>
                <label className="connector-form-field mailbox-port">
                  <span className="connector-form-label">Port</span>
                  <input
                    className="connector-input"
                    inputMode="numeric"
                    value={form.smtpPort}
                    aria-invalid={shown.smtpPort !== undefined || undefined}
                    onChange={(e) => set({ smtpPort: e.target.value })}
                  />
                </label>
              </div>
              {shown.smtpPort && <span className="connector-error">{shown.smtpPort}</span>}
              <span id={`${id}-smtp-hint`} className="connector-hint">
                Only needed for an email bridge to answer from this mailbox. Same user name and app password; 465 is
                encrypted from the start, other ports must offer STARTTLS.
              </span>
              <span className="connector-hint">
                Use an app password from your mail provider, not your account's own. The connection is always encrypted,
                and the password stays in your computer's keychain, never shown to a bot.
              </span>
            </>
          ) : accounts.length === 0 ? (
            <p className="connector-hint">
              Connect your {form.kind === "gmail" ? "Google" : "Microsoft"} account in Settings › Connected apps first,
              then come back to add its mailbox.
            </p>
          ) : (
            <div className="connector-form-field">
              <label className="connector-form-label" htmlFor={`${id}-account`}>
                Account
              </label>
              <Select
                id={`${id}-account`}
                value={form.connectorId}
                options={[
                  { value: "", label: "Pick an account", disabled: true },
                  ...accounts.map((a) => ({ value: a.id, label: a.name })),
                ]}
                onChange={(connectorId) => set({ connectorId })}
              />
              {shown.connectorId && <span className="connector-error">{shown.connectorId}</span>}
            </div>
          )}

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
          <button
            type="button"
            className="button primary"
            disabled={busy || (form.kind !== "imap" && accounts.length === 0)}
            onClick={() => void add()}
          >
            {busy ? "Signing in…" : "Add"}
          </button>
        </div>
      </div>
    </div>
  );
}
