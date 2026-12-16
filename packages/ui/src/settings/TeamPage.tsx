// Settings › Team (issues 286, 402): the team's name, the people with their roles and last activity, handing the team
// over, the team's settings, and invites with their role and expiry.
import { useEffect, useId, useState } from "react";
import type { Account, PublicBot, PublicMailbox, TeamChange } from "../../../contracts/src/index.ts";
import "../connectors/connectors.css";
import { call } from "../gateway.ts";
import { Avatar } from "../shell/Avatar.tsx";
import { ConfirmDialog } from "../shell/BotMenu.tsx";
import { InviteDialog } from "../team/InviteDialog.tsx";
import { initials, personOf, refreshTeam, useTeam } from "../team/team-state.ts";
import {
  canChangeRole,
  canInvite,
  canRemove,
  canTransfer,
  inviteLine,
  inviteLink,
  lastActiveLabel,
  manages as managesTeam,
  rememberInvites,
} from "../team/team-view.ts";
import { Row, Section, Select, Switch } from "./controls.tsx";
import "./knowledge.css";
import "./team.css";

const ROLE_LABEL: Record<Account["role"], string> = { owner: "Owner", admin: "Admin", member: "Member" };
const ROLE_OPTIONS = [
  { value: "admin", label: "Admin" },
  { value: "member", label: "Member" },
] as const;

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function TeamPage({ bots = [] }: { bots?: readonly PublicBot[] }) {
  const team = useTeam();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [inviting, setInviting] = useState(false);
  const [removing, setRemoving] = useState<Account>();
  const [handing, setHanding] = useState<Account>();
  const [copied, setCopied] = useState<string>();
  const [name, setName] = useState<string>();
  const [mailboxes, setMailboxes] = useState<PublicMailbox[]>();
  const nameId = useId();
  const ids = useId();
  const me = team?.me ?? undefined;
  const owner = me?.role === "owner";

  // The owner picks which of their mailboxes sends invites; only mailboxes that can send are offered.
  useEffect(() => {
    if (!owner) return;
    call("listMailboxes")
      .then(setMailboxes)
      .catch((err: unknown) => console.warn("Couldn't list mailboxes:", err));
  }, [owner]);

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
  if (!me) {
    return (
      <p className="settings-note connectors-intro">
        Bots here run for one person. To share them with a team, run SmartyPrompts on a server and make an account
        there.
      </p>
    );
  }
  const admin = managesTeam(me);
  const settings = team.settings;
  const now = Date.now();
  const update = (patch: TeamChange) => change(() => call("updateTeam", patch));
  const saveName = () => {
    const next = name?.trim();
    if (next === undefined) return;
    setName(undefined);
    if (next && next !== team.name) void update({ name: next });
  };

  const copy = async (id: string) => {
    let url = inviteLink(id);
    if (!url) {
      // Only a hash is kept, so a fresh link is made for the same invite (issue 412); the old one stops working.
      try {
        const made = await call("inviteLink", id);
        rememberInvites([made]);
        url = made.url;
      } catch (err) {
        setError(`Couldn't make a link. (${errorText(err)})`);
        return;
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      setCopied(id);
    } catch (err) {
      setError(`Couldn't copy the link: ${url}`);
      console.warn("Couldn't copy an invite link:", err);
    }
  };

  const senders = (mailboxes ?? []).filter((m) => m.canSend !== false);

  return (
    <>
      <p className="settings-note connectors-intro">
        Everyone here has their own sign-in, memory, vault and connected apps. Bots and their computers stay private
        until their owner shares them or adds them to the team.
      </p>
      {error && (
        <p className="settings-note" data-tone="error" role="alert">
          {error}
        </p>
      )}

      <Section title="Team">
        <Row label="Team name" htmlFor={admin ? nameId : undefined}>
          {admin ? (
            <input
              id={nameId}
              className="connector-input team-name-input"
              value={name ?? team.name ?? ""}
              maxLength={200}
              disabled={busy}
              onChange={(e) => setName(e.target.value)}
              onBlur={saveName}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
                if (e.key === "Escape" && name !== undefined) {
                  e.preventDefault();
                  e.stopPropagation();
                  setName(undefined);
                }
              }}
            />
          ) : (
            <span className="settings-value">{team.name ?? "Team"}</span>
          )}
        </Row>
      </Section>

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
                <span className="settings-description">
                  {p.id === me.id ? "Active now" : lastActiveLabel(p.lastActiveAt, now)}
                </span>
              </span>
              <span className="knowledge-actions">
                {canChangeRole(me, p) ? (
                  <Select
                    id={`${ids}-role-${p.id}`}
                    label={`${p.name}'s role`}
                    value={p.role === "admin" ? "admin" : "member"}
                    options={ROLE_OPTIONS}
                    disabled={busy}
                    onChange={(role) => void change(() => call("setPersonRole", p.id, role))}
                  />
                ) : (
                  <span className="team-role">{ROLE_LABEL[p.role]}</span>
                )}
                {canTransfer(me, p) && (
                  <button
                    type="button"
                    className="button secondary small"
                    disabled={busy}
                    aria-label={`Make ${p.name} the owner`}
                    onClick={() => setHanding(p)}
                  >
                    Make owner
                  </button>
                )}
                {canRemove(me, p) && (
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

      <Section title="Team bots">
        {bots.some((b) => b.team) ? (
          <ul className="connector-list" aria-label="Team bots">
            {bots
              .filter((b) => b.team)
              .map((b) => {
                const owner = b.ownerId === me.id ? "you" : (personOf(team, b.ownerId)?.name ?? "someone");
                const last = b.lastActiveAt
                  ? lastActiveLabel(new Date(b.lastActiveAt).toISOString(), now)
                  : "No chats yet";
                const routines = b.routines?.length ? b.routines.map((r) => r.name).join(", ") : "no routines";
                return (
                  <li key={b.id} className="connector-row team-person">
                    <Avatar avatar={b.avatar} size="small" />
                    <span className="connector-text">
                      <span className="settings-label">{b.name}</span>
                      <span className="settings-description">
                        Added by {owner} · {last} · {routines}
                      </span>
                    </span>
                  </li>
                );
              })}
          </ul>
        ) : (
          <p className="connector-empty">No team bots yet. A bot's owner adds it to the team from the bot's panel.</p>
        )}
      </Section>

      {canInvite(me, settings) && (
        <Section title="Invites">
          <div className="team-invite">
            <p className="settings-description">
              Invite by email, or make a link to send yourself. Each link works once, for the days you choose.
            </p>
            <div className="knowledge-actions team-invite-actions">
              <button type="button" className="button primary small" onClick={() => setInviting(true)}>
                Invite people
              </button>
            </div>
          </div>
          {team.invites.length > 0 && (
            <ul className="connector-list team-invites" aria-label="Invites">
              {team.invites.map((i) => {
                const known = inviteLink(i.id) !== undefined;
                return (
                  <li key={i.id} className="connector-row" data-expired={i.expired || undefined}>
                    <span className="connector-text">
                      <span className="settings-label">{i.email ?? "Invite link"}</span>
                      <span className="settings-description">{inviteLine(i)}</span>
                    </span>
                    <span className="knowledge-actions">
                      {!i.expired && (
                        <button
                          type="button"
                          className="button secondary small"
                          aria-label={`Copy the link${i.email ? ` for ${i.email}` : ""}`}
                          title={known ? undefined : "Makes a new link. The one sent before stops working."}
                          onClick={() => void copy(i.id)}
                        >
                          {copied === i.id ? "Copied" : "Copy link"}
                        </button>
                      )}
                      <button
                        type="button"
                        className="button secondary small"
                        disabled={busy}
                        aria-label={`Revoke the invite${i.email ? ` for ${i.email}` : ""}`}
                        onClick={() => void change(() => call("revokeInvite", i.id))}
                      >
                        {i.expired ? "Remove" : "Revoke"}
                      </button>
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </Section>
      )}

      {admin && settings && (
        <Section title="Team settings">
          <Row
            label="Only admins invite"
            description="When off, members can invite members too."
            htmlFor={`${ids}-admins-invite`}
          >
            <Switch
              id={`${ids}-admins-invite`}
              checked={settings.invitesByAdminsOnly}
              disabled={busy}
              onChange={(on) => void update({ invitesByAdminsOnly: on })}
            />
          </Row>
          <Row
            label="Members edit team bots"
            description="When off, a member's change to a team bot waits for its owner or an admin to approve it."
            htmlFor={`${ids}-members-edit`}
          >
            <Switch
              id={`${ids}-members-edit`}
              checked={settings.membersEditTeamBots}
              disabled={busy}
              onChange={(on) => void update({ membersEditTeamBots: on })}
            />
          </Row>
          {owner && (
            <Row
              label="Send invites from"
              description={
                senders.length
                  ? "Invites by email go out from this mailbox. Without one, you get links to send yourself."
                  : "Add a mailbox that can send in Settings › Mailboxes to email invites."
              }
              htmlFor={`${ids}-mailbox`}
            >
              <Select
                id={`${ids}-mailbox`}
                value={settings.inviteMailboxId ?? ""}
                options={[
                  { value: "", label: "Don't email (links only)" },
                  ...senders.map((m) => ({ value: m.id, label: m.address })),
                ]}
                disabled={busy || mailboxes === undefined}
                onChange={(v) => void update({ inviteMailboxId: v || null })}
              />
            </Row>
          )}
        </Section>
      )}

      {inviting && (
        <InviteDialog
          me={me}
          name={team.name}
          settings={settings}
          onDone={() => void refreshTeam()}
          onClose={() => setInviting(false)}
        />
      )}

      {handing && (
        <ConfirmDialog
          title={`Make ${handing.name} the owner?`}
          text={`${handing.name} will own the team and decide everyone's roles. You become an admin and keep your own bots and things. Only the new owner can hand it back.`}
          confirmLabel="Make owner"
          busyLabel="Handing over…"
          danger
          busy={busy}
          error={error}
          onConfirm={() =>
            void change(() => call("transferOwnership", handing.id)).then((ok) => {
              if (ok) setHanding(undefined);
            })
          }
          onCancel={() => setHanding(undefined)}
        />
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
