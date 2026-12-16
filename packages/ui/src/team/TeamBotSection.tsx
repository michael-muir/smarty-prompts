// A bot's Team section in its panel (issue 402): "Add to team" for its owner; on a team bot, who owns it, its
// activity and routines, its proposals to approve or reject (or, for a member, their own), and its team memory.
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import type { Memory, Proposal, PublicBot } from "../../../contracts/src/index.ts";
import { call } from "../gateway.ts";
import { canAddToTeam, decidesFor, proposalLine, proposalSummary, sortProposals } from "./proposal-view.ts";
import { secretsLabel } from "./share-warning.ts";
import { personOf, useTeam } from "./team-state.ts";
import { keepSecretsArg, lastActiveLabel } from "./team-view.ts";

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function TeamBotSection({
  bot,
  onChanged,
  Section,
}: {
  bot: PublicBot;
  /** The bot after it joined the team. */
  onChanged(bot: PublicBot): void;
  /** The panel's own section frame. */
  Section: (props: { title: string; children: ReactNode }) => ReactNode;
}) {
  const team = useTeam();
  const me = team?.me;
  const [adding, setAdding] = useState(false);
  const [proposals, setProposals] = useState<Proposal[]>();
  const [facts, setFacts] = useState<Memory[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const decides = decidesFor(me, bot);

  const read = useCallback(async () => {
    if (!bot.team) return;
    try {
      setProposals(sortProposals(await call("listProposals", bot.id)));
      if (decides) setFacts(await call("teamMemories", bot.id));
    } catch (err) {
      console.warn("Couldn't read the team bot's proposals or memory:", err);
      setError(`Couldn't read its proposals: ${errorText(err)}`);
    }
  }, [bot.id, bot.team, decides]);

  useEffect(() => {
    setProposals(undefined);
    setFacts(undefined);
    setError(undefined);
    void read();
  }, [read]);

  /** Runs a change, then reads the proposals and memory again (an approval may have changed both). */
  const change = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await work();
      setError(undefined);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
      void read();
    }
  };

  if (!me || (!bot.team && !canAddToTeam(me, bot))) return null;

  if (!bot.team) {
    return (
      <Section title="Team">
        <div className="panel-row">
          <span className="row-text">
            <span className="row-title">Add to team</span>
            <span className="row-subtitle">Everyone uses it; their changes come to you to approve.</span>
          </span>
          <button type="button" className="button secondary small" onClick={() => setAdding(true)}>
            Add
          </button>
        </div>
        {adding && (
          <AddToTeamDialog
            bot={bot}
            onDone={(updated) => {
              setAdding(false);
              onChanged(updated);
            }}
            onCancel={() => setAdding(false)}
          />
        )}
      </Section>
    );
  }

  const owner = bot.ownerId === me.id ? "You" : (personOf(team, bot.ownerId)?.name ?? "Someone");
  const name = (id: string) => (id === me.id ? "You" : personOf(team, id)?.name);
  const last = bot.lastActiveAt
    ? lastActiveLabel(new Date(bot.lastActiveAt).toISOString(), Date.now())
    : "No chats yet";
  const routines = bot.routines ?? [];

  return (
    <Section title="Team bot">
      <div className="panel-row">
        <span className="row-title">Owner</span>
        <span className="row-value">{owner}</span>
      </div>
      <div className="panel-row">
        <span className="row-title">Last active</span>
        <span className="row-value">{last.replace(/^Active /, "")}</span>
      </div>
      <div className="panel-row">
        <span className="row-title">Routines</span>
        <span className="row-value">{routines.length ? routines.map((r) => r.name).join(", ") : "None"}</span>
      </div>

      <h4 className="panel-subheading">{decides ? "Proposals" : "Your proposals"}</h4>
      {proposals === undefined ? (
        <p className="panel-note">Loading…</p>
      ) : proposals.length === 0 ? (
        <p className="panel-note">
          {decides ? "No proposals. Members' changes wait here for you." : "Your changes wait here for review."}
        </p>
      ) : (
        <ul className="team-proposals" aria-label="Proposals">
          {proposals.map((p) => {
            const what = proposalSummary(p);
            return (
              <li key={p.id} className="panel-row" data-status={p.status}>
                <span className="row-text">
                  <span className="row-title">{what}</span>
                  <span className="row-subtitle">{proposalLine(p, name(p.by), decides)}</span>
                </span>
                {decides && p.status === "pending" && (
                  <span className="team-proposal-actions">
                    <button
                      type="button"
                      className="button secondary small"
                      disabled={busy}
                      aria-label={`Reject: ${what}`}
                      onClick={() => void change(() => call("decideProposal", bot.id, p.id, "reject"))}
                    >
                      Reject
                    </button>
                    <button
                      type="button"
                      className="button primary small"
                      disabled={busy}
                      aria-label={`Approve: ${what}`}
                      onClick={() => void change(() => call("decideProposal", bot.id, p.id, "approve"))}
                    >
                      Approve
                    </button>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {decides && (
        <>
          <h4 className="panel-subheading">Team memory</h4>
          {facts === undefined ? (
            <p className="panel-note">Loading…</p>
          ) : facts.length === 0 ? (
            <p className="panel-note">Nothing shared yet. Share a fact from Settings › Memory.</p>
          ) : (
            <ul className="team-proposals" aria-label="Team memory">
              {facts.map((m) => (
                <li key={m.id} className="panel-row">
                  <span className="row-text">
                    <span className="row-title team-fact">{m.text}</span>
                    {m.personId && <span className="row-subtitle">From {name(m.personId) ?? "someone"}</span>}
                  </span>
                  <span className="team-proposal-actions">
                    <button
                      type="button"
                      className="button secondary small"
                      disabled={busy}
                      aria-label={`Make "${m.text}" personal again`}
                      onClick={() => void change(() => call("demoteMemories", bot.id, [m.id]))}
                    >
                      Make personal
                    </button>
                    <button
                      type="button"
                      className="button secondary small"
                      disabled={busy}
                      aria-label={`Delete "${m.text}"`}
                      onClick={() => void change(() => call("deleteTeamMemory", bot.id, m.id))}
                    >
                      Delete
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {error && (
        <p className="panel-note" data-tone="error" role="alert">
          {error}
        </p>
      )}
    </Section>
  );
}

/** Adding a bot to the team: it says what changes, and asks which of the bot's secrets to keep (issue 412). */
function AddToTeamDialog({
  bot,
  onDone,
  onCancel,
}: {
  bot: PublicBot;
  onDone(bot: PublicBot): void;
  onCancel(): void;
}) {
  const id = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const [keep, setKeep] = useState(true);
  const [names, setNames] = useState<readonly string[]>([]);
  // Every secret is kept unless unticked.
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const secrets = bot.secretCount ?? 0;

  // Names, never values (issue 412); without them the dialog falls back to keep all or none.
  useEffect(() => {
    if (!(bot.secretCount ?? 0)) return;
    call("botSecretNames", bot.id)
      .then((got) => {
        setNames(got);
        setKept(new Set(got));
      })
      .catch((err: unknown) => console.warn("Couldn't list the bot's secret names:", err));
  }, [bot.id, bot.secretCount]);

  useEffect(() => {
    dialog.current?.querySelector<HTMLElement>("input, .button.secondary")?.focus();
  }, []);

  const add = async () => {
    setBusy(true);
    setError(undefined);
    try {
      onDone(await call("addBotToTeam", bot.id, keepSecretsArg(secrets, names, keep, kept)));
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (!busy) onCancel();
    } else if (e.key === "Tab") {
      const focusable = [...(dialog.current?.querySelectorAll<HTMLElement>("input, button:not(:disabled)") ?? [])];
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
        className="confirm-dialog team-add-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-text`}
        onKeyDown={onKeyDown}
      >
        <h2 id={`${id}-title`} className="confirm-title">
          Add {bot.name} to the team?
        </h2>
        <p id={`${id}-text`} className="confirm-text">
          Everyone on the team can chat with it. You, the team's owner and admins change it; members' changes come to
          you as proposals. This can't be undone here.
        </p>
        {names.length > 0 && (
          <fieldset className="team-add-secrets">
            <legend className="confirm-text">
              It holds {secretsLabel(names.length)}. The team's runs can use the ones you keep; the others are deleted
              from the bot.
            </legend>
            {names.map((name) => (
              <label key={name} className="connector-check">
                <input
                  type="checkbox"
                  checked={kept.has(name)}
                  onChange={(e) => {
                    const on = e.currentTarget.checked;
                    setKept((was) => {
                      const next = new Set(was);
                      if (on) next.add(name);
                      else next.delete(name);
                      return next;
                    });
                  }}
                />
                Keep <code>{name}</code>
              </label>
            ))}
          </fieldset>
        )}
        {secrets > 0 && names.length === 0 && (
          <fieldset className="team-add-secrets">
            <legend className="confirm-text">It holds {secretsLabel(secrets)}.</legend>
            <label className="connector-check">
              <input type="radio" name={`${id}-secrets`} checked={keep} onChange={() => setKeep(true)} />
              Keep them: the team's runs can use them
            </label>
            <label className="connector-check">
              <input type="radio" name={`${id}-secrets`} checked={!keep} onChange={() => setKeep(false)} />
              Leave them behind: they're deleted from the bot
            </label>
          </fieldset>
        )}
        {error && (
          <p className="confirm-error" role="alert">
            {error}
          </p>
        )}
        <div className="confirm-actions">
          <button type="button" className="button secondary" disabled={busy} onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="button primary" disabled={busy} onClick={() => void add()}>
            {busy ? "Adding…" : "Add to team"}
          </button>
        </div>
      </div>
    </div>
  );
}
