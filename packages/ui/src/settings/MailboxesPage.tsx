// Settings › Mailboxes (issue 282): the mailboxes routines can watch, each with Check and Remove, and Add mailbox. IMAP
// rows set their SMTP server for email bridge replies, and mailboxes that can't send say how to fix it (issue 387).
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { PublicConnector, PublicMailbox } from "../../../contracts/src/index.ts";
import "../connectors/connectors.css";
import { call } from "../gateway.ts";
import { MailboxDialog } from "../mail/MailboxDialog.tsx";
import { type MailAccount, mailAccounts, mailboxLine, sendProblem, smtpProblems } from "../mail/mailbox-view.ts";
import "../mail/mail.css";
import { ConfirmDialog } from "../shell/BotMenu.tsx";

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** An envelope, for every kind: the row's line names the kind. */
export const MAIL_ICON = <path d="M2.5 4h11v8h-11zM2.5 4.5 8 9l5.5-4.5" />;

export function MailboxesPage({ now = Date.now }: { now?: () => number }) {
  const [mailboxes, setMailboxes] = useState<PublicMailbox[]>();
  const [accounts, setAccounts] = useState<readonly MailAccount[]>([]);
  const [error, setError] = useState<string>();
  const [status, setStatus] = useState<{ id: string; text: string; tone?: "error" }>();
  const [checking, setChecking] = useState<string>();
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<PublicMailbox>();
  const [removeBusy, setRemoveBusy] = useState(false);
  const [removeError, setRemoveError] = useState<string>();
  const [editing, setEditing] = useState<string>();
  const addButton = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null>(null);

  const reload = useCallback(async () => {
    try {
      setMailboxes(await call("listMailboxes"));
      setError(undefined);
    } catch (err) {
      setError(`Couldn't read your mailboxes: ${message(err)}`);
    }
  }, []);

  useEffect(() => {
    void reload();
    // Gmail and Outlook mailboxes use an account already connected: Google or Microsoft with mail (issue 289, issue
    // 290), else a connected app.
    Promise.all([
      call("integrationConnections").catch((err: unknown) => {
        console.warn("Couldn't read the connected accounts:", err);
        return [];
      }),
      call("listConnectors").catch((err: unknown) => {
        console.warn("Couldn't read the connected apps:", err);
        return [] as PublicConnector[];
      }),
    ]).then(([own, apps]) => setAccounts(mailAccounts(own, apps)));
  }, [reload]);

  const check = async (m: PublicMailbox) => {
    setChecking(m.id);
    setStatus(undefined);
    try {
      await call("checkMailbox", m.id);
      setStatus({ id: m.id, text: `${m.address} signed in.` });
      await reload();
    } catch (err) {
      setStatus({ id: m.id, text: message(err), tone: "error" });
    } finally {
      setChecking(undefined);
    }
  };

  const confirmRemove = async () => {
    if (!removing) return;
    setRemoveBusy(true);
    setRemoveError(undefined);
    try {
      await call("removeMailbox", removing.id);
      setRemoving(undefined);
      await reload();
      requestAnimationFrame(() => addButton.current?.focus());
    } catch (err) {
      setRemoveError(message(err));
    } finally {
      setRemoveBusy(false);
    }
  };

  if (!mailboxes) {
    return (
      <p className="settings-note" data-tone={error ? "error" : undefined}>
        {error ?? "Loading…"}
      </p>
    );
  }
  return (
    <>
      <p className="settings-note connectors-intro">
        Routines can start when an email arrives in a mailbox you connect here, and an Email bridge (Settings › Bridges)
        can give a bot an address in one. Only what you set up reads it, and bots treat what an email says as
        information, not instructions.
      </p>
      {error && (
        <p className="settings-note connectors-intro" data-tone="error" role="alert">
          {error}
        </p>
      )}
      <div className="mailbox-bar">
        <button
          ref={addButton}
          type="button"
          className="button primary small"
          onClick={(e) => {
            opener.current = e.currentTarget;
            setAdding(true);
          }}
        >
          Add mailbox
        </button>
      </div>
      <div className="settings-card">
        {mailboxes.length === 0 ? (
          <p className="connector-empty">No mailboxes yet. Add one to start routines from email.</p>
        ) : (
          <ul className="connector-list">
            {mailboxes.map((m) => (
              <li key={m.id} className="connector-row mailbox-row">
                <svg
                  className="icon mailbox-kind"
                  viewBox="0 0 16 16"
                  aria-hidden="true"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  {MAIL_ICON}
                </svg>
                <span className="connector-text">
                  <span className="settings-label">{m.address}</span>
                  <span className="settings-description">{mailboxLine(m, now())}</span>
                  {sendProblem(m) && (
                    <span className="settings-description mailbox-status" data-tone="attention">
                      {sendProblem(m)}
                    </span>
                  )}
                  {status?.id === m.id && (
                    <span
                      className="settings-description mailbox-status"
                      role={status.tone ? "alert" : "status"}
                      data-tone={status.tone}
                    >
                      {status.text}
                    </span>
                  )}
                </span>
                <span className="mailbox-actions">
                  {m.kind === "imap" && (
                    <button
                      type="button"
                      className="button secondary small"
                      aria-expanded={editing === m.id}
                      aria-controls={editing === m.id ? `smtp-${m.id}` : undefined}
                      aria-label={`SMTP server for ${m.address}`}
                      onClick={() => setEditing(editing === m.id ? undefined : m.id)}
                    >
                      SMTP
                    </button>
                  )}
                  <button
                    type="button"
                    className="button secondary small"
                    disabled={checking === m.id}
                    aria-label={`Check ${m.address}`}
                    onClick={() => void check(m)}
                  >
                    {checking === m.id ? "Checking…" : "Check"}
                  </button>
                  <button
                    type="button"
                    className="button secondary small"
                    aria-label={`Remove ${m.address}`}
                    onClick={(e) => {
                      opener.current = e.currentTarget;
                      setRemoveError(undefined);
                      setRemoving(m);
                    }}
                  >
                    Remove
                  </button>
                </span>
                {editing === m.id && (
                  <SmtpEditor
                    id={`smtp-${m.id}`}
                    mailbox={m}
                    onSaved={(saved) => {
                      setMailboxes((list) => list?.map((x) => (x.id === saved.id ? saved : x)));
                      setStatus({ id: m.id, text: saved.smtpHost ? "SMTP server saved." : "SMTP server removed." });
                      setEditing(undefined);
                    }}
                  />
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      {adding && (
        <MailboxDialog
          accounts={accounts}
          onAdd={async (input) => {
            await call("addMailbox", input);
            setAdding(false);
            await reload();
            requestAnimationFrame(() => addButton.current?.focus());
          }}
          onClose={() => {
            setAdding(false);
            requestAnimationFrame(() => opener.current?.focus());
          }}
        />
      )}
      {removing && (
        <ConfirmDialog
          title={`Remove ${removing.address}?`}
          text="Routines that start from its email stop starting. Its password is removed from this computer's keychain."
          confirmLabel="Remove"
          busyLabel="Removing…"
          danger
          busy={removeBusy}
          error={removeError}
          onConfirm={() => void confirmRemove()}
          onCancel={() => {
            setRemoving(undefined);
            requestAnimationFrame(() => opener.current?.focus());
          }}
        />
      )}
    </>
  );
}

/** Under an IMAP row (issue 387): its SMTP server for email bridge replies, set or cleared with PATCH /mailboxes/:id. */
function SmtpEditor({ id, mailbox, onSaved }: { id: string; mailbox: PublicMailbox; onSaved(m: PublicMailbox): void }) {
  const uid = useId();
  const [host, setHost] = useState(mailbox.smtpHost ?? "");
  const [port, setPort] = useState(String(mailbox.smtpPort ?? 465));
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const first = useRef<HTMLInputElement>(null);
  const problems = smtpProblems(host, port, true);
  const shown = tried ? problems : {};

  useEffect(() => {
    first.current?.focus();
  }, []);

  const save = async (clear: boolean) => {
    setTried(true);
    if (!clear && Object.keys(problems).length > 0) return;
    setBusy(true);
    setError(undefined);
    try {
      const smtp = clear ? { smtpHost: "" } : { smtpHost: host.trim(), smtpPort: Number(port) };
      onSaved(await call("setMailboxSmtp", mailbox.id, smtp));
    } catch (err) {
      setError(message(err));
      setBusy(false);
    }
  };

  return (
    <form
      id={id}
      className="mailbox-smtp"
      onSubmit={(e) => {
        e.preventDefault();
        void save(false);
      }}
    >
      <div className="mailbox-server-row">
        <label className="connector-form-field">
          <span className="connector-form-label">SMTP server</span>
          <input
            ref={first}
            className="connector-input"
            value={host}
            placeholder="smtp.example.com"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={shown.smtpHost !== undefined || undefined}
            aria-describedby={`${uid}-hint`}
            onChange={(e) => setHost(e.target.value)}
          />
          {shown.smtpHost && <span className="connector-error">{shown.smtpHost}</span>}
        </label>
        <label className="connector-form-field mailbox-port">
          <span className="connector-form-label">Port</span>
          <input
            className="connector-input"
            inputMode="numeric"
            value={port}
            aria-invalid={shown.smtpPort !== undefined || undefined}
            onChange={(e) => setPort(e.target.value)}
          />
        </label>
      </div>
      {shown.smtpPort && <span className="connector-error">{shown.smtpPort}</span>}
      <span id={`${uid}-hint`} className="connector-hint">
        Email bridges reply through it with the same user name and app password. 465 is encrypted from the start; other
        ports must offer STARTTLS.
      </span>
      {error && (
        <p className="confirm-error" role="alert">
          {error}
        </p>
      )}
      <div className="mailbox-smtp-actions">
        {mailbox.smtpHost && (
          <button type="button" className="button secondary small" disabled={busy} onClick={() => void save(true)}>
            Remove
          </button>
        )}
        <button type="submit" className="button primary small" disabled={busy}>
          {busy ? "Saving…" : "Save"}
        </button>
      </div>
    </form>
  );
}
