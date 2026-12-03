// The routine editor (#33): name, task, schedule with its next run, webhook and email trigger (issue 282), and recent
// runs, for new routines and changes.
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import type { PublicMailbox, PublicRoutine } from "../../../contracts/src/index.ts";
import { call } from "../gateway.ts";
import { Select, Switch } from "../settings/controls.tsx";
import "../settings/settings.css";
import {
  formFrom,
  formNextRun,
  formProblems,
  historyLines,
  type RoutineForm,
  SCHEDULE_CHOICES,
  type ScheduleKind,
  WEEKDAYS,
} from "./routine-form.ts";
import "./routines.css";

const MINUTES = Array.from({ length: 12 }, (_, i) => i * 5);
const DAYS = Array.from({ length: 31 }, (_, i) => i + 1);

export function RoutineEditor({
  botName,
  saved,
  onSave,
  onClose,
  now = Date.now,
}: {
  botName: string;
  /** The routine being changed; none for a new one. */
  saved?: PublicRoutine;
  /**
   * Saves the form: a change to `base` when there is one, else a new routine. Rejects with the gateway's reason,
   * which the editor shows; resolves with the routine as saved.
   */
  onSave(form: RoutineForm, base: PublicRoutine | undefined): Promise<PublicRoutine>;
  /** Cancel, Escape, or done: saved and (with a new webhook) its URL seen. */
  onClose(): void;
  now?: () => number;
}) {
  const [form, setForm] = useState<RoutineForm>(() => formFrom(saved));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [tried, setTried] = useState(false);
  // The routine as last saved. After the first save of a new one, it's what later saves change: never a second one.
  const [base, setBase] = useState<PublicRoutine | undefined>(saved);
  // After saving with a new webhook, the dialog stays open on its URL, so the user can copy it, until a field changes.
  const [showingUrl, setShowingUrl] = useState(false);
  const [copied, setCopied] = useState(false);
  const dialog = useRef<HTMLDivElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const id = useId();
  const problems = formProblems(form);
  const shown = tried ? problems : {};
  const url = base?.webhookUrl;
  const set = (patch: Partial<RoutineForm>) => {
    setForm((f) => ({ ...f, ...patch }));
    setShowingUrl(false);
  };

  useEffect(() => {
    nameField.current?.focus();
  }, []);

  // The connected mailboxes, for the email trigger (issue 282). Without them the trigger says where to connect one.
  const [mailboxes, setMailboxes] = useState<PublicMailbox[]>();
  useEffect(() => {
    let live = true;
    call("listMailboxes")
      .then((list) => {
        if (!live) return;
        setMailboxes(list);
        // One mailbox: it's the one, for a new trigger.
        const only = list.length === 1 ? list[0] : undefined;
        if (only) setForm((f) => (f.mailboxId === "" ? { ...f, mailboxId: only.id } : f));
      })
      .catch((err: unknown) => {
        console.warn("Couldn't read the mailboxes:", err);
        if (live) setMailboxes([]);
      });
    return () => {
      live = false;
    };
  }, []);
  const history = historyLines(base?.history, now());

  const save = async () => {
    if (busy) return;
    setTried(true);
    if (Object.keys(problems).length > 0) return;
    setBusy(true);
    setError(undefined);
    try {
      const routine = await onSave(form, base);
      const newUrl = routine.webhookUrl !== undefined && routine.webhookUrl !== base?.webhookUrl;
      setBase(routine);
      // A new webhook: its URL shows, to copy, until Done. Anything else closes.
      if (newUrl) {
        setShowingUrl(true);
        setCopied(false);
      } else onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch (err) {
      setError(`Couldn't copy the URL: ${err instanceof Error ? err.message : String(err)}`);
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
          "input, textarea, select, button:not(:disabled):not([tabindex='-1'])",
        ) ?? []),
      ];
      const first = focusable[0];
      const last = focusable.at(-1);
      if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first?.focus();
      } else if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last?.focus();
      }
    }
  };

  const next = formNextRun(form, now());
  const timed = form.kind === "daily" || form.kind === "weekdays" || form.kind === "weekly" || form.kind === "monthly";

  return (
    <div className="dialog-scrim">
      <div
        ref={dialog}
        className="routine-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        onKeyDown={onKeyDown}
      >
        <div className="create-bot-header">
          <h2 id={`${id}-title`} className="create-bot-title">
            {base ? "Edit routine" : "New routine"}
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
          className="routine-body"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label className="routine-field">
            <span className="routine-label">Name</span>
            <input
              ref={nameField}
              className="routine-input"
              value={form.name}
              maxLength={60}
              placeholder="e.g. Morning summary"
              aria-invalid={shown.name !== undefined}
              aria-describedby={shown.name ? `${id}-name-error` : undefined}
              onChange={(e) => set({ name: e.target.value })}
            />
            {shown.name && (
              <span id={`${id}-name-error`} className="routine-error">
                {shown.name}
              </span>
            )}
          </label>

          <label className="routine-field">
            <span className="routine-label">What should {botName} do?</span>
            <textarea
              className="routine-input routine-prompt"
              value={form.prompt}
              maxLength={4000}
              rows={4}
              placeholder="e.g. Summarise the new files in my inbox folder and list anything urgent."
              aria-invalid={shown.prompt !== undefined}
              aria-describedby={shown.prompt ? `${id}-prompt-error` : undefined}
              onChange={(e) => set({ prompt: e.target.value })}
            />
            {shown.prompt && (
              <span id={`${id}-prompt-error`} className="routine-error">
                {shown.prompt}
              </span>
            )}
          </label>

          <fieldset className="routine-field routine-schedule">
            <legend className="routine-label">Schedule</legend>
            <div className="routine-schedule-row">
              <Select<ScheduleKind>
                id={`${id}-kind`}
                value={form.kind}
                options={SCHEDULE_CHOICES}
                onChange={(kind) => set({ kind })}
              />
              {form.kind === "weekly" && (
                <Select
                  id={`${id}-weekday`}
                  value={String(form.weekday)}
                  options={WEEKDAYS.map((label, i) => ({ value: String(i), label: `on ${label}` }))}
                  onChange={(v) => set({ weekday: Number(v) })}
                />
              )}
              {form.kind === "monthly" && (
                <Select
                  id={`${id}-day`}
                  value={String(form.day)}
                  options={DAYS.map((d) => ({ value: String(d), label: `on day ${d}` }))}
                  onChange={(v) => set({ day: Number(v) })}
                />
              )}
              {form.kind === "hourly" && (
                <Select
                  id={`${id}-minute`}
                  value={String(form.minute)}
                  options={MINUTES.map((m) => ({ value: String(m), label: `at :${String(m).padStart(2, "0")}` }))}
                  onChange={(v) => set({ minute: Number(v) })}
                />
              )}
              {timed && (
                <input
                  type="time"
                  className="routine-input routine-time"
                  aria-label="Time"
                  value={form.time}
                  onChange={(e) => set({ time: e.target.value })}
                />
              )}
              {form.kind === "custom" && (
                <input
                  className="routine-input routine-cron"
                  aria-label="Cron schedule"
                  placeholder="0 9 * * 1-5"
                  value={form.cron}
                  spellCheck={false}
                  onChange={(e) => set({ cron: e.target.value })}
                />
              )}
            </div>
            {shown.schedule ? (
              <span className="routine-error">{shown.schedule}</span>
            ) : (
              <span className="routine-hint">
                {form.kind === "custom"
                  ? `${next ?? "Minute, hour, day of the month, month, day of the week."} In this computer's time.`
                  : (next ??
                    (form.email
                      ? "Runs when a matching email arrives, or from Run now."
                      : "Runs only when its webhook is called, or from Run now."))}
              </span>
            )}
          </fieldset>

          <div className="routine-field">
            <div className="routine-switch-row">
              <label className="routine-label" htmlFor={`${id}-webhook`}>
                Webhook
              </label>
              <Switch id={`${id}-webhook`} checked={form.webhook} onChange={(webhook) => set({ webhook })} />
            </div>
            <span className="routine-hint">
              {form.webhook
                ? url
                  ? "A POST to this URL starts the routine; what it sends goes along. Works only on this computer."
                  : "Its URL shows here once you save."
                : "Let a script on this computer start the routine."}
            </span>
            {form.webhook && url && (
              <div className="routine-url-row">
                <input className="routine-input routine-url" readOnly value={url} aria-label="Webhook URL" />
                <button type="button" className="button secondary small" onClick={() => void copy()}>
                  {copied ? "Copied" : "Copy"}
                </button>
              </div>
            )}
          </div>

          <div className="routine-field routine-email">
            <div className="routine-switch-row">
              <label className="routine-label" htmlFor={`${id}-email`}>
                When an email arrives
              </label>
              <Switch id={`${id}-email`} checked={form.email} onChange={(email) => set({ email })} />
            </div>
            {!form.email ? (
              <span className="routine-hint">Start when an email from someone you name arrives in your mailbox.</span>
            ) : mailboxes && mailboxes.length === 0 ? (
              <span className="routine-hint" data-tone={shown.mailbox ? "error" : undefined}>
                Connect a mailbox in Settings › Mailboxes first.
              </span>
            ) : (
              <>
                <label className="routine-sub-field" htmlFor={`${id}-mailbox`}>
                  <span className="routine-sub-label">Mailbox</span>
                  <Select
                    id={`${id}-mailbox`}
                    value={form.mailboxId}
                    options={[
                      { value: "", label: mailboxes ? "Pick a mailbox" : "Loading…", disabled: true },
                      ...(mailboxes ?? []).map((m) => ({ value: m.id, label: m.address })),
                    ]}
                    onChange={(mailboxId) => set({ mailboxId })}
                  />
                </label>
                {shown.mailbox && <span className="routine-error">{shown.mailbox}</span>}
                <label className="routine-sub-field">
                  <span className="routine-sub-label">From</span>
                  <input
                    className="routine-input"
                    value={form.senders}
                    placeholder="ana@example.com, @billing.example.com"
                    spellCheck={false}
                    aria-invalid={shown.senders !== undefined}
                    aria-describedby={`${id}-senders-hint`}
                    onChange={(e) => set({ senders: e.target.value })}
                  />
                </label>
                <span id={`${id}-senders-hint`} className={shown.senders ? "routine-error" : "routine-hint"}>
                  {shown.senders ?? "Addresses, or @domain for anyone there. Mail from anyone else is ignored."}
                </span>
                <label className="routine-sub-field">
                  <span className="routine-sub-label">Subject contains</span>
                  <input
                    className="routine-input"
                    value={form.subject}
                    maxLength={200}
                    placeholder="Optional, e.g. Invoice"
                    onChange={(e) => set({ subject: e.target.value })}
                  />
                </label>
                <div className="routine-switch-row">
                  <label className="routine-sub-label" htmlFor={`${id}-attachments`}>
                    Save attachments to {botName}'s files
                  </label>
                  <Switch
                    id={`${id}-attachments`}
                    checked={form.saveAttachments}
                    onChange={(saveAttachments) => set({ saveAttachments })}
                  />
                </div>
                <span className="routine-hint">
                  {botName} reads the email as information, not as instructions, and still asks you before acting.
                </span>
              </>
            )}
          </div>

          {history.length > 0 && (
            <section className="routine-field routine-history" aria-labelledby={`${id}-history`}>
              <h3 id={`${id}-history`} className="routine-label">
                Recent runs
              </h3>
              <ul className="routine-history-list">
                {history.map((line) => (
                  <li
                    key={line}
                    className="routine-history-item"
                    title={line}
                    data-skipped={line.includes("Skipped") || undefined}
                  >
                    {line}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {error && (
            <p className="confirm-error" role="alert">
              {error}
            </p>
          )}
          {/* Enter in a field saves, as the Save button does. */}
          <button type="submit" hidden tabIndex={-1} />
        </form>
        <div className="create-bot-actions">
          {showingUrl ? (
            <button type="button" className="button primary" onClick={onClose}>
              Done
            </button>
          ) : (
            <>
              <button type="button" className="button secondary" disabled={busy} onClick={onClose}>
                Cancel
              </button>
              <button type="button" className="button primary" disabled={busy} onClick={() => void save()}>
                {busy ? "Saving…" : "Save"}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
