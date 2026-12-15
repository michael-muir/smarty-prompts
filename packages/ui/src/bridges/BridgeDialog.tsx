// Adding a bridge (issues 326, 357): pick the app, name it, fill in its fields and say who may talk to it. The fields
// come from the gateway for the newer apps. The gateway checks the credentials with the app before it keeps anything,
// so Add waits for that and shows its answer.
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import type { BridgeApp, NewBridge, PublicMailbox } from "../../../contracts/src/index.ts";
import "../connectors/connectors.css";
import { call } from "../gateway.ts";
import { KIND_NAMES, sendProblem } from "../mail/mailbox-view.ts";
import { Select } from "../settings/controls.tsx";
import {
  ALLOW_REMOTE,
  ALLOW_REMOTE_LABEL,
  APP_NAMES,
  APP_NOTES,
  type BridgeForm,
  bridgeProblems,
  bridgeToNew,
  EMAIL_ALIAS,
  EMAIL_MAILBOX,
  emailAddress,
  emptyBridge,
  type FormField,
  fieldsFor,
  GUIDE_NOTE,
  newVerifyToken,
  offeredApps,
  REMOTE_YES,
  SIGNAL_LINK_STEPS,
  signalConfig,
  TEAMS_NOTE,
  USER_ID_HINT,
  VERIFY_TOKEN,
} from "./bridge-view.ts";
import "./bridges.css";

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function BridgeDialog({
  onAdd,
  onClose,
}: {
  /** Rejects with the gateway's reason, which the dialog shows. */
  onAdd(input: NewBridge): Promise<void>;
  onClose(): void;
}) {
  const [form, setForm] = useState<BridgeForm>(emptyBridge);
  const [apps, setApps] = useState<BridgeApp[]>();
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [copied, setCopied] = useState<string>();
  const [qr, setQr] = useState<
    { state: "loading" } | { state: "shown"; image: string } | { state: "error"; text: string }
  >();
  const dialog = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLInputElement>(null);
  const id = useId();
  const fields = fieldsFor(form.kind, apps);
  const problems = bridgeProblems(form, fields);
  const shown = tried ? problems : {};
  const set = (patch: Partial<BridgeForm>) => setForm((f) => ({ ...f, ...patch }));

  useEffect(() => {
    first.current?.focus();
  }, []);

  // The apps this gateway can bridge (issue 351). An older gateway, or a failed call, leaves the Phase 10 four.
  useEffect(() => {
    let live = true;
    call("listBridgeApps").then(
      (list) => {
        if (live) setApps(list);
      },
      (err: unknown) => console.warn("Couldn't list the bridge apps:", message(err)),
    );
    return () => {
      live = false;
    };
  }, []);

  // WhatsApp's verify token: made here, so the owner can copy the same one into Meta (issue 357).
  const needsToken = fields.some((f) => f.name === VERIFY_TOKEN) && !form.secrets[VERIFY_TOKEN];
  useEffect(() => {
    if (needsToken) setForm((f) => ({ ...f, secrets: { ...f.secrets, [VERIFY_TOKEN]: newVerifyToken() } }));
  }, [needsToken]);

  // Email (issue 387): the person's connected mailboxes to pick from, read when Email is picked.
  const [mailboxes, setMailboxes] = useState<PublicMailbox[]>();
  const isEmail = form.kind === "email";
  useEffect(() => {
    if (!isEmail) return;
    let live = true;
    call("listMailboxes").then(
      (list) => {
        if (live) setMailboxes(list);
      },
      (err: unknown) => {
        if (live) setError(`Couldn't read your mailboxes: ${message(err)}`);
      },
    );
    return () => {
      live = false;
    };
  }, [isEmail]);
  const mailbox = mailboxes?.find((m) => m.id === form.secrets[EMAIL_MAILBOX]);
  const address = mailbox ? emailAddress(mailbox.address, form.secrets[EMAIL_ALIAS]) : undefined;

  const pick = (kind: BridgeForm["kind"]) => {
    set({ kind });
    setQr(undefined);
    setCopied(undefined);
  };

  const add = async () => {
    if (busy) return;
    setTried(true);
    if (Object.keys(problems).length > 0) return;
    setBusy(true);
    setError(undefined);
    try {
      await onAdd(bridgeToNew(form, fields));
    } catch (err) {
      setError(message(err));
      setBusy(false);
    }
  };

  const copy = async (name: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(name);
    } catch (err) {
      setError(`Couldn't copy: ${message(err)}`);
    }
  };

  const linkSignal = async () => {
    setQr({ state: "loading" });
    try {
      const { qr: image } = await call("linkSignal", signalConfig(form, fields));
      setQr({ state: "shown", image });
    } catch (err) {
      const text = /not found|404/i.test(message(err))
        ? "This gateway can't link Signal numbers yet. Update it, or link from the signal-cli server."
        : message(err);
      setQr({ state: "error", text });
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
          "input:not([type='radio']):not(:disabled), input[type='radio']:checked, textarea, button:not(:disabled):not([tabindex='-1'])",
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

  const field = (f: FormField) => {
    const value = form.secrets[f.name] ?? "";
    const hintId = `${id}-${f.name}-hint`;
    if (f.name === ALLOW_REMOTE) {
      // Signal's server has no password (issue 354): the owner says so in one tick, sent as "yes".
      return (
        <label key={`${form.kind}-${f.name}`} className="connector-check bridge-remote">
          <input
            type="checkbox"
            checked={value === REMOTE_YES}
            aria-describedby={f.hint ? hintId : undefined}
            onChange={(e) => set({ secrets: { ...form.secrets, [f.name]: e.target.checked ? REMOTE_YES : "" } })}
          />
          {ALLOW_REMOTE_LABEL}
          {f.hint && (
            <span id={hintId} className="connector-hint">
              {f.hint}
            </span>
          )}
        </label>
      );
    }
    if (isEmail && f.name === EMAIL_MAILBOX) {
      // A mailbox from Settings › Mailboxes (issue 387); one that can't send says how to fix it.
      const problem = mailbox ? sendProblem(mailbox) : undefined;
      return (
        <div key={`${form.kind}-${f.name}`} className="connector-form-field">
          <label className="connector-form-label" htmlFor={`${id}-${f.name}`}>
            {f.label}
          </label>
          {mailboxes && mailboxes.length === 0 ? (
            <span className="connector-hint">
              No mailboxes yet. Add one in Settings › Mailboxes (Gmail, Outlook or IMAP), then come back.
            </span>
          ) : (
            <Select
              id={`${id}-${f.name}`}
              value={value}
              options={[
                { value: "", label: mailboxes ? "Pick a mailbox" : "Loading…", disabled: true },
                ...(mailboxes ?? []).map((m) => ({
                  value: m.id,
                  label: `${m.address} (${KIND_NAMES[m.kind]})${m.canSend === false ? " · can't send yet" : ""}`,
                })),
              ]}
              onChange={(v) => set({ secrets: { ...form.secrets, [f.name]: v } })}
            />
          )}
          {shown[f.name] && <span className="connector-error">{shown[f.name]}</span>}
          {problem && (
            <span className="connector-error" role="status">
              {problem}
            </span>
          )}
        </div>
      );
    }
    if (f.name === VERIFY_TOKEN) {
      return (
        <div key={`${form.kind}-${f.name}`} className="connector-form-field">
          <label className="connector-form-label" htmlFor={`${id}-${f.name}`}>
            {f.label}
          </label>
          <div className="bridge-inline">
            <input
              id={`${id}-${f.name}`}
              className="connector-input connector-mono"
              value={value}
              readOnly
              spellCheck={false}
              aria-describedby={hintId}
            />
            <button type="button" className="button secondary small" onClick={() => void copy(f.name, value)}>
              {copied === f.name ? "Copied" : "Copy"}
            </button>
          </div>
          <span id={hintId} className="connector-hint">
            {f.hint ?? "Made for you. Paste it into your Meta app's webhook settings with the webhook URL."}
          </span>
        </div>
      );
    }
    return (
      <label key={`${form.kind}-${f.name}`} className="connector-form-field">
        <span className="connector-form-label">{f.label}</span>
        <input
          className={f.masked ? "connector-input" : "connector-input connector-mono"}
          type={f.masked ? "password" : "text"}
          value={value}
          placeholder={f.placeholder ?? (f.required ? undefined : "Optional")}
          autoComplete={f.masked ? "new-password" : "off"}
          spellCheck={false}
          aria-invalid={shown[f.name] !== undefined || undefined}
          aria-describedby={f.hint ? hintId : undefined}
          onChange={(e) => set({ secrets: { ...form.secrets, [f.name]: e.target.value } })}
        />
        {shown[f.name] && <span className="connector-error">{shown[f.name]}</span>}
        {f.hint && (
          <span id={hintId} className="connector-hint">
            {f.hint}
          </span>
        )}
      </label>
    );
  };

  const note = APP_NOTES[form.kind];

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
            {offeredApps(apps).map((a) => (
              <label key={a.kind} className="connector-check" data-disabled={a.unavailable ? "true" : undefined}>
                <input
                  type="radio"
                  name={`${id}-kind`}
                  value={a.kind}
                  checked={form.kind === a.kind}
                  disabled={a.unavailable !== undefined}
                  aria-describedby={a.unavailable ? `${id}-${a.kind}-off` : undefined}
                  onChange={() => pick(a.kind)}
                />
                {APP_NAMES[a.kind]}
              </label>
            ))}
          </fieldset>
          {offeredApps(apps)
            .filter((a) => a.unavailable)
            .map((a) => (
              <span key={a.kind} id={`${id}-${a.kind}-off`} className="connector-hint bridge-unavailable">
                {a.unavailable}
              </span>
            ))}

          {form.kind === "teams" && (
            <p className="bridge-note" role="note">
              {TEAMS_NOTE}
            </p>
          )}
          {note && (
            <p className="bridge-note" role="note">
              {note}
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

          {fields.map(field)}

          {isEmail && address && (
            <div className="connector-form-field">
              <label className="connector-form-label" htmlFor={`${id}-address`}>
                The bot's address
              </label>
              <div className="bridge-inline">
                <input
                  id={`${id}-address`}
                  className="connector-input connector-mono"
                  value={address}
                  readOnly
                  spellCheck={false}
                  aria-describedby={`${id}-address-hint`}
                />
                <button type="button" className="button secondary small" onClick={() => void copy("address", address)}>
                  {copied === "address" ? "Copied" : "Copy"}
                </button>
              </div>
              <span id={`${id}-address-hint`} className="connector-hint">
                People write to this. Once it's added, link it to a bot under Manage.
              </span>
            </div>
          )}

          {form.kind === "signal" && (
            <div className="connector-form-field bridge-qr-step">
              <div className="bridge-inline">
                <button
                  type="button"
                  className="button secondary small"
                  disabled={qr?.state === "loading"}
                  onClick={() => void linkSignal()}
                >
                  {qr?.state === "loading" ? "Asking the server…" : "Link a new number"}
                </button>
                <span className="connector-hint">For a number that isn't on this signal-cli server yet.</span>
              </div>
              {qr?.state === "shown" && (
                <figure className="bridge-qr">
                  <img src={qr.image} alt="QR code to link this number in Signal" />
                  <figcaption className="connector-hint">{SIGNAL_LINK_STEPS}</figcaption>
                </figure>
              )}
              {qr?.state === "error" && (
                <span className="connector-error" role="alert">
                  {qr.text}
                </span>
              )}
            </div>
          )}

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
