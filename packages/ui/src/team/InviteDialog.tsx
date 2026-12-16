// The invite dialog (issue 402), after the reference's "Invite teammates": the team's name, addresses separated by
// commas or a link instead, the role and how long it works. Then the links to copy, for anyone not emailed.
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import type { Account, NewInvite, TeamSettings } from "../../../contracts/src/index.ts";
import { INVITE_DAYS } from "../../../contracts/src/index.ts";
import "../connectors/connectors.css";
import { call } from "../gateway.ts";
import { Select } from "../settings/controls.tsx";
import { daysLabel, EXPIRY_DAYS, emailsProblem, manages, rememberInvites, splitEmails } from "./team-view.ts";

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function InviteDialog({
  me,
  name,
  settings,
  onDone,
  onClose,
}: {
  me: Account;
  name: string | undefined;
  settings: TeamSettings | undefined;
  /** After invites are made or the name changed: read the team again. */
  onDone(): void;
  onClose(): void;
}) {
  const id = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const [teamName, setTeamName] = useState(name ?? "");
  const [emails, setEmails] = useState("");
  const [role, setRole] = useState<"member" | "admin">("member");
  const [days, setDays] = useState<number>(INVITE_DAYS.default);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [made, setMade] = useState<NewInvite[]>();
  const [copied, setCopied] = useState<string>();
  const admin = manages(me);
  const list = splitEmails(emails);
  const emailed = !!settings?.inviteMailboxId;

  useEffect(() => {
    dialog.current?.querySelector<HTMLElement>("input, textarea")?.focus();
  }, []);

  const send = async (asLink: boolean) => {
    if (busy) return;
    const problem = asLink ? undefined : list.length ? emailsProblem(list) : "Type at least one email address.";
    if (problem) return setError(problem);
    setBusy(true);
    setError(undefined);
    try {
      const trimmed = teamName.trim();
      if (admin && trimmed && trimmed !== name) await call("updateTeam", { name: trimmed });
      const got = await call("invite", { ...(asLink ? {} : { emails: list }), role, expiresInDays: days });
      rememberInvites(got);
      setMade(got);
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const copy = async (m: NewInvite) => {
    try {
      await navigator.clipboard.writeText(m.url);
      setCopied(m.invite.id);
    } catch (err) {
      setError(`Couldn't copy the link. Select it and copy it yourself. (${errorText(err)})`);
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
          "input, select, textarea, button:not(:disabled):not([tabindex='-1'])",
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
        className="connector-dialog invite-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-text`}
        onKeyDown={onKeyDown}
      >
        <div className="create-bot-header invite-header">
          <div>
            <h2 id={`${id}-title`} className="create-bot-title">
              Invite teammates
            </h2>
            <p id={`${id}-text`} className="settings-description">
              {made
                ? "Send each link to its person. A link works once."
                : emailed
                  ? "Each address gets its own link by email. Everyone has their own sign-in, memory and vault."
                  : "You'll get a link for each person to send yourself. Everyone has their own sign-in, memory and vault."}
            </p>
          </div>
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

        {made ? (
          <div className="connector-body">
            <ul className="invite-made" aria-label="New invites">
              {made.map((m) => (
                <li key={m.invite.id} className="invite-made-row">
                  <span className="connector-text">
                    <span className="settings-label">{m.invite.email ?? "Invite link"}</span>
                    <span className="settings-description" data-tone={m.sendError ? "error" : undefined}>
                      {m.invite.sentBy === "email"
                        ? "Emailed"
                        : m.sendError
                          ? `Not emailed: ${m.sendError} Send the link yourself.`
                          : `Works once, for ${daysLabel(days)}`}
                    </span>
                  </span>
                  {m.invite.sentBy !== "email" && (
                    <button
                      type="button"
                      className="button secondary small"
                      aria-label={`Copy the link${m.invite.email ? ` for ${m.invite.email}` : ""}`}
                      onClick={() => void copy(m)}
                    >
                      {copied === m.invite.id ? "Copied" : "Copy link"}
                    </button>
                  )}
                </li>
              ))}
            </ul>
            {error && (
              <p className="confirm-error" role="alert">
                {error}
              </p>
            )}
          </div>
        ) : (
          <form
            className="connector-body"
            onSubmit={(e) => {
              e.preventDefault();
              void send(false);
            }}
          >
            {admin && (
              <label className="connector-form-field">
                <span className="connector-form-label">Team name</span>
                <input
                  className="connector-input"
                  value={teamName}
                  maxLength={200}
                  autoComplete="off"
                  onChange={(e) => setTeamName(e.target.value)}
                />
              </label>
            )}
            <label className="connector-form-field">
              <span className="connector-form-label">Email</span>
              <textarea
                className="connector-input invite-emails"
                rows={3}
                value={emails}
                placeholder="Email addresses, separated by commas"
                spellCheck={false}
                autoComplete="off"
                onChange={(e) => setEmails(e.target.value)}
              />
            </label>
            <div className="invite-options">
              <div className="connector-form-field">
                <label className="connector-form-label" htmlFor={`${id}-role`}>
                  Joins as
                </label>
                <Select<"member" | "admin">
                  id={`${id}-role`}
                  value={role}
                  options={[
                    { value: "member" as const, label: "Member" },
                    ...(admin ? [{ value: "admin" as const, label: "Admin" }] : []),
                  ]}
                  disabled={busy}
                  onChange={setRole}
                />
              </div>
              <div className="connector-form-field">
                <label className="connector-form-label" htmlFor={`${id}-days`}>
                  Link works for
                </label>
                <Select
                  id={`${id}-days`}
                  value={String(days)}
                  options={EXPIRY_DAYS.map((d) => ({ value: String(d), label: daysLabel(d) }))}
                  disabled={busy}
                  onChange={(v) => setDays(Number(v))}
                />
              </div>
            </div>
            {error && (
              <p className="confirm-error" role="alert">
                {error}
              </p>
            )}
            <button type="submit" hidden tabIndex={-1} />
          </form>
        )}

        <div className="create-bot-actions">
          {made ? (
            <button type="button" className="button primary" onClick={onClose}>
              Done
            </button>
          ) : (
            <>
              <button type="button" className="button secondary" disabled={busy} onClick={() => void send(true)}>
                Create link
              </button>
              <button
                type="button"
                className="button primary"
                disabled={busy || list.length === 0}
                onClick={() => void send(false)}
              >
                {busy ? "Sending…" : !emailed ? "Make links" : list.length > 1 ? "Send invites" : "Send invite"}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
