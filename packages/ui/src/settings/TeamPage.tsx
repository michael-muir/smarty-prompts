// Settings › Team (issue 286): the people on this gateway, their roles, invite links, and removing someone.
import { useId, useState } from "react";
import type { Account, NewInvite, Role } from "../../../contracts/src/index.ts";
import "../connectors/connectors.css";
import { call } from "../gateway.ts";
import { ConfirmDialog } from "../shell/BotMenu.tsx";
import { initials, refreshTeam, useTeam } from "../team/team-state.ts";
import { Section, Select } from "./controls.tsx";
import "./knowledge.css";
import "./team.css";

const ROLE_LABEL: Record<Role, string> = { owner: "Owner", admin: "Admin", member: "Member" };
const ROLE_OPTIONS = [
  { value: "admin", label: "Admin" },
  { value: "member", label: "Member" },
] as const;

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });

export function TeamPage() {
  const team = useTeam();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<NewInvite>();
  const [copied, setCopied] = useState(false);
  const [removing, setRemoving] = useState<Account>();
  const linkId = useId();

  const change = async (work: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    try {
      await work();
      setError(undefined);
      return true;
    } catch (err) {
      setError(errorText(err));
      return false;
    } finally {
      setBusy(false);
      void refreshTeam();
    }
  };

  if (!team) return <p className="settings-note">Loading…</p>;
  const me = team.me;
  if (!me) {
    return (
      <p className="settings-note connectors-intro">
        Bots here run for one person. To share them with a team, run SmartyPrompts on a server and make an account
        there.
      </p>
    );
  }
  const manages = me.role === "owner" || me.role === "admin";

  const invite = () =>
    change(async () => {
      setCopied(false);
      setMade(await call("createInvite"));
    });

  const copy = async () => {
    if (!made) return;
    try {
      await navigator.clipboard.writeText(made.url);
      setCopied(true);
    } catch (err) {
      setError(`Couldn't copy the link. Select it and copy it yourself. (${errorText(err)})`);
    }
  };

  return (
    <>
      <p className="settings-note connectors-intro">
        Everyone here has their own sign-in, memory, vault and connected apps. Bots and their computers stay private
        until their owner shares them.
      </p>
      {error && (
        <p className="settings-note" data-tone="error" role="alert">
          {error}
        </p>
      )}

      <Section title="People">
        <ul className="connector-list" aria-label="People">
          {team.people.map((p) => (
            <li key={p.id} className="connector-row team-person">
              <span className="team-avatar" aria-hidden="true">
                {initials(p.name)}
              </span>
              <span className="connector-text">
                <span className="settings-label">
                  {p.name}
                  {p.id === me.id && <span className="team-you"> (you)</span>}
                </span>
                <span className="settings-description">Joined {day(p.createdAt)}</span>
              </span>
              <span className="knowledge-actions">
                {me.role === "owner" && p.role !== "owner" ? (
                  <Select
                    id={`role-${p.id}`}
                    label={`${p.name}'s role`}
                    value={p.role === "admin" ? "admin" : "member"}
                    options={ROLE_OPTIONS}
                    disabled={busy}
                    onChange={(role) => void change(() => call("setPersonRole", p.id, role))}
                  />
                ) : (
                  <span className="team-role">{ROLE_LABEL[p.role]}</span>
                )}
                {manages && p.role !== "owner" && p.id !== me.id && (me.role === "owner" || p.role === "member") && (
                  <button
                    type="button"
                    className="button secondary small"
                    disabled={busy}
                    aria-label={`Remove ${p.name}`}
                    onClick={() => setRemoving(p)}
                  >
                    Remove
                  </button>
                )}
              </span>
            </li>
          ))}
        </ul>
      </Section>

      {manages && (
        <Section title="Invite">
          <div className="team-invite">
            <p className="settings-description">
              A link works once, for seven days. Send it to one person; they choose their name and password.
            </p>
            {made ? (
              <div className="team-link">
                <label className="visually-hidden" htmlFor={linkId}>
                  Invite link
                </label>
                <input
                  id={linkId}
                  className="connector-input team-link-input"
                  readOnly
                  value={made.url}
                  onFocus={(e) => e.currentTarget.select()}
                />
                <button type="button" className="button primary small" onClick={() => void copy()}>
                  {copied ? "Copied" : "Copy"}
                </button>
              </div>
            ) : null}
            <div className="knowledge-actions team-invite-actions">
              <button type="button" className="button secondary small" disabled={busy} onClick={() => void invite()}>
                {made ? "Make another link" : "Make an invite link"}
              </button>
            </div>
          </div>
          {team.invites.length > 0 && (
            <ul className="connector-list team-invites" aria-label="Open invites">
              {team.invites.map((i) => (
                <li key={i.id} className="connector-row">
                  <span className="connector-text">
                    <span className="settings-label">Invite link</span>
                    <span className="settings-description">
                      Made {day(i.createdAt)}, works until {day(i.expiresAt)}
                    </span>
                  </span>
                  <span className="knowledge-actions">
                    <button
                      type="button"
                      className="button secondary small"
                      disabled={busy}
                      onClick={() =>
                        void change(async () => {
                          await call("revokeInvite", i.id);
                          if (made?.invite.id === i.id) setMade(undefined);
                        })
                      }
                    >
                      Turn off
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}

      {removing && (
        <ConfirmDialog
          title={`Remove ${removing.name}?`}
          text="They're signed out everywhere at once. What they made stays, and passes to the team's owner."
          confirmLabel="Remove"
          busyLabel="Removing…"
          danger
          busy={busy}
          error={error}
          onConfirm={() =>
            void change(() => call("removePerson", removing.id)).then((ok) => {
              if (ok) setRemoving(undefined);
            })
          }
          onCancel={() => setRemoving(undefined)}
        />
      )}
    </>
  );
}
