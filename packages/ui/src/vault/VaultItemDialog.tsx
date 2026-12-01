// A vault item, new or saved (#35): a login, a payment card or contact info. Saved secrets are never shown: their
// fields start empty and replace the saved value only when typed in.
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import type { PublicBot, VaultInput } from "../../../../../server/src/types.ts";
import "../connectors/connectors.css";
import { type AddressForm, formProblems, formToInput, KIND_LABELS, type VaultForm } from "./vault-view.ts";
import "./vault.css";

/** The gateway's limits, so the form never takes more than a save would. */
const MAX_LENGTH = { title: 60, username: 200, holder: 100, name: 100, email: 200, phone: 40 } as const;

export function VaultItemDialog({
  initial,
  heading,
  editing,
  bots,
  onSave,
  onDelete,
  onClose,
}: {
  initial: VaultForm;
  /** The saved item's title, for the dialog's heading. */
  heading?: string;
  /** A saved item: secret fields may stay empty, and Delete is offered. */
  editing: boolean;
  bots: readonly PublicBot[];
  /** Rejects with the gateway's reason, which the dialog shows. */
  onSave(input: VaultInput): Promise<void>;
  onDelete?(): void;
  onClose(): void;
}) {
  const [form, setForm] = useState<VaultForm>(initial);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const dialog = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLInputElement>(null);
  const id = useId();
  const problems = formProblems(form, editing);
  const shown = tried ? problems : {};
  const set = (patch: Partial<VaultForm>) => setForm((f) => ({ ...f, ...patch }));
  const setAddress = (patch: Partial<AddressForm>) => setForm((f) => ({ ...f, address: { ...f.address, ...patch } }));
  const kind = form.kind;
  // A saved secret's field is empty; its placeholder says it's there.
  const saved = editing ? "Saved" : undefined;

  useEffect(() => {
    first.current?.focus();
  }, []);

  const save = async () => {
    if (busy) return;
    setTried(true);
    if (Object.keys(problems).length > 0) return;
    setBusy(true);
    setError(undefined);
    try {
      await onSave(formToInput(form));
      // Secrets leave the page as soon as they're saved.
      setForm((f) => ({ ...f, password: "", number: "", cvc: "" }));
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
          "input:not(:disabled), textarea, select, button:not(:disabled):not([tabindex='-1'])",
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
    label: string,
    input: ReactNode,
    opts: { problem?: string | undefined; hint?: string | undefined } = {},
  ) => (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control comes in as `input`, every caller passes one.
    <label className="connector-form-field">
      <span className="connector-form-label">{label}</span>
      {input}
      {opts.problem ? (
        <span className="connector-error">{opts.problem}</span>
      ) : opts.hint ? (
        <span className="connector-hint">{opts.hint}</span>
      ) : null}
    </label>
  );

  const text = (
    key: "title" | "username" | "holder" | "name" | "email" | "phone",
    opts: { placeholder?: string; invalid?: boolean; first?: boolean; type?: string; autoComplete?: string } = {},
  ) => (
    <input
      {...(opts.first ? { ref: first } : {})}
      className="connector-input"
      type={opts.type ?? "text"}
      value={form[key]}
      maxLength={MAX_LENGTH[key]}
      placeholder={opts.placeholder}
      autoComplete={opts.autoComplete ?? "off"}
      aria-invalid={opts.invalid || undefined}
      onChange={(e) => set({ [key]: e.target.value })}
    />
  );

  const secret = (key: "password" | "number" | "cvc", placeholder: string, invalid: boolean) => (
    <input
      className="connector-input connector-mono"
      type="password"
      value={form[key]}
      placeholder={saved ?? placeholder}
      autoComplete="off"
      spellCheck={false}
      inputMode={key === "password" ? undefined : "numeric"}
      maxLength={key === "password" ? 1000 : key === "cvc" ? 4 : 23}
      aria-invalid={invalid || undefined}
      onChange={(e) => set({ [key]: e.target.value })}
    />
  );

  const address = (title: string) => (
    <fieldset className="connector-form-field vault-address">
      <legend className="connector-form-label">{title}</legend>
      <input
        className="connector-input"
        maxLength={100}
        aria-label="Street"
        placeholder="Street"
        value={form.address.line1}
        onChange={(e) => setAddress({ line1: e.target.value })}
      />
      <input
        className="connector-input"
        maxLength={100}
        aria-label="Apartment, suite (optional)"
        placeholder="Apartment, suite (optional)"
        value={form.address.line2}
        onChange={(e) => setAddress({ line2: e.target.value })}
      />
      <div className="vault-pair">
        <input
          className="connector-input"
          maxLength={100}
          aria-label="City"
          placeholder="City"
          value={form.address.city}
          onChange={(e) => setAddress({ city: e.target.value })}
        />
        <input
          className="connector-input"
          maxLength={100}
          aria-label="State or region (optional)"
          placeholder="State or region"
          value={form.address.region}
          onChange={(e) => setAddress({ region: e.target.value })}
        />
      </div>
      <div className="vault-pair">
        <input
          className="connector-input"
          maxLength={100}
          aria-label="Postal code"
          placeholder="Postal code"
          value={form.address.postalCode}
          onChange={(e) => setAddress({ postalCode: e.target.value })}
        />
        <input
          className="connector-input"
          maxLength={100}
          aria-label="Country"
          placeholder="Country"
          value={form.address.country}
          onChange={(e) => setAddress({ country: e.target.value })}
        />
      </div>
      {shown.address && <span className="connector-error">{shown.address}</span>}
    </fieldset>
  );

  const grants =
    kind === "card" ? (
      <p className="connector-hint">Bots ask you every time they use a card.</p>
    ) : (
      <fieldset className="connector-form-field">
        <legend className="connector-form-label">Bots that can use it without asking</legend>
        {bots.length === 0 ? (
          <span className="connector-hint">No bots yet.</span>
        ) : (
          <div className="connector-bots">
            {bots.map((b) => (
              <label key={b.id} className="connector-check">
                <input
                  type="checkbox"
                  checked={form.grants.includes(b.id)}
                  onChange={(e) =>
                    set({
                      grants: e.target.checked ? [...form.grants, b.id] : form.grants.filter((g) => g !== b.id),
                    })
                  }
                />
                {b.name}
              </label>
            ))}
          </div>
        )}
        <span className="connector-hint">
          {kind === "login"
            ? "Only on the login's sites. Other bots, and other sites, ask you first."
            : "Other bots ask you first."}
        </span>
      </fieldset>
    );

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
            {editing ? heading || KIND_LABELS[kind] : `New ${KIND_LABELS[kind].toLowerCase()}`}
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
            void save();
          }}
        >
          {kind === "login" && (
            <>
              {field("Name", text("title", { first: true, placeholder: "e.g. GitHub", invalid: !!shown.title }), {
                problem: shown.title,
              })}
              {field("Username or email", text("username", { placeholder: "e.g. pat@example.com" }))}
              {field("Password", secret("password", "Password", !!shown.password), { problem: shown.password })}
              {field(
                "Sites",
                <textarea
                  className="connector-input connector-mono"
                  rows={2}
                  value={form.sites}
                  placeholder="e.g. github.com"
                  maxLength={2000}
                  spellCheck={false}
                  onChange={(e) => set({ sites: e.target.value })}
                />,
                { hint: "One per line. Bots say which site they'll use it on." },
              )}
              {field(
                "Notes (optional)",
                <textarea
                  className="connector-input"
                  rows={2}
                  value={form.notes}
                  maxLength={5000}
                  onChange={(e) => set({ notes: e.target.value })}
                />,
                { hint: "A bot allowed to use this login sees its notes." },
              )}
            </>
          )}
          {kind === "card" && (
            <>
              {field(
                "Name on the card",
                text("holder", { first: true, placeholder: "e.g. Pat Lee", invalid: !!shown.holder }),
                { problem: shown.holder },
              )}
              {field("Card number", secret("number", "1234 5678 9012 3456", !!shown.number), {
                problem: shown.number,
              })}
              <div className="vault-pair">
                {field(
                  "Expiry",
                  <input
                    className="connector-input connector-mono"
                    value={form.expiry}
                    placeholder="MM/YY"
                    maxLength={7}
                    inputMode="numeric"
                    autoComplete="off"
                    aria-invalid={!!shown.expiry || undefined}
                    onChange={(e) => set({ expiry: e.target.value })}
                  />,
                  { problem: shown.expiry },
                )}
                {field("Security code", secret("cvc", "CVC", !!shown.cvc), { problem: shown.cvc })}
              </div>
              {field("Nickname (optional)", text("title", { placeholder: "e.g. Work card" }))}
              {address("Billing address (optional)")}
            </>
          )}
          {kind === "contact" && (
            <>
              {field("Full name", text("name", { first: true, placeholder: "e.g. Pat Lee" }), {
                problem: shown.contact,
              })}
              {field("Email", text("email", { type: "email", placeholder: "e.g. pat@example.com" }))}
              {field("Phone", text("phone", { type: "tel", placeholder: "e.g. +1 555 0100" }))}
              {address("Address (optional)")}
              {field("Label (optional)", text("title", { placeholder: "e.g. Home" }), {
                hint: "Shown in the list. The name is used if you leave it empty.",
              })}
            </>
          )}
          {grants}
          <span className="connector-hint">
            {editing ? "Saved passwords, numbers and codes stay hidden; type in a field to replace one. " : ""}
            Kept in your computer's keychain. A bot gets an item only after you say yes.
          </span>
          {error && (
            <p className="confirm-error" role="alert">
              {error}
            </p>
          )}
          <button type="submit" hidden tabIndex={-1} />
        </form>
        <div className="create-bot-actions">
          {editing && onDelete && (
            <button type="button" className="button secondary vault-delete" disabled={busy} onClick={onDelete}>
              Delete
            </button>
          )}
          <button type="button" className="button secondary" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="button primary" disabled={busy} onClick={() => void save()}>
            {busy ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
}
