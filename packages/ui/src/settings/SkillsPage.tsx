// Settings › Skills (issue 262): the skills every bot shares, searched as in the reference's list, to view, edit or delete.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { Skill, SkillSummary } from "../../../contracts/src/index.ts";
import "../connectors/connectors.css";
import { call } from "../gateway.ts";
import { ConfirmDialog } from "../shell/BotMenu.tsx";
import "./knowledge.css";
import { shownSkills } from "./knowledge.ts";

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Whether the gateway keeps memory and skills (issue 262); an older gateway answers 404, and the pages stay hidden. */
export function useKnowledge(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let live = true;
    call("listSkills")
      .then(() => live && setOn(true))
      .catch((err: unknown) => {
        // An older gateway, or one without the stores: the pages stay hidden.
        console.info("Memory and skills aren't available:", err instanceof Error ? err.message : err);
        if (live) setOn(false);
      });
    return () => {
      live = false;
    };
  }, []);
  return on;
}

export function SkillsPage() {
  const [skills, setSkills] = useState<SkillSummary[]>();
  const [error, setError] = useState<string>();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<Skill>();
  const [deleting, setDeleting] = useState<SkillSummary>();
  const [busy, setBusy] = useState(false);
  const reading = useRef(0);

  const refresh = useCallback(() => {
    const ticket = ++reading.current;
    call("listSkills")
      .then((list) => {
        if (reading.current !== ticket) return;
        setSkills(list);
        setError(undefined);
      })
      .catch((err: unknown) => {
        if (reading.current !== ticket) return;
        console.warn("Couldn't read the skills:", err);
        setError(`Couldn't read the skills: ${errorText(err)}`);
      });
  }, []);
  useEffect(refresh, [refresh]);

  const run = async (work: () => Promise<unknown>): Promise<boolean> => {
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
    }
  };

  if (!skills) {
    return (
      <p className="settings-note" data-tone={error ? "error" : undefined}>
        {error ?? "Loading…"}
      </p>
    );
  }
  const shown = shownSkills(skills, query);
  return (
    <>
      <p className="settings-note connectors-intro">
        Skills are steps a bot has learned for a task. Every bot can use them; a bot asks before it saves a new one.
      </p>
      {error && (
        <p className="settings-note connectors-intro" data-tone="error" role="alert">
          {error}
        </p>
      )}
      <div className="knowledge-bar">
        <input
          type="search"
          className="connector-input"
          aria-label="Search skills"
          placeholder="Search skills"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <div className="settings-card">
        {skills.length === 0 ? (
          <p className="connector-empty">No skills yet. Ask a bot to save the steps of a task as a skill.</p>
        ) : shown.length === 0 ? (
          <p className="connector-empty">Nothing matches.</p>
        ) : (
          <ul className="connector-list skill-list">
            {shown.map((s) =>
              open?.slug === s.slug ? (
                <li key={s.slug} className="connector-row">
                  <SkillEditor
                    skill={open}
                    busy={busy}
                    onCancel={() => setOpen(undefined)}
                    onSave={(draft) =>
                      void run(() => call("updateSkill", s.slug, draft)).then((ok) => {
                        if (ok) setOpen(undefined);
                        refresh();
                      })
                    }
                  />
                </li>
              ) : (
                <li key={s.slug} className="connector-row">
                  <svg className="icon skill-icon" viewBox="0 0 16 16" aria-hidden="true">
                    <path
                      d="M3.5 2.5h6l3 3v8h-9zM9.5 2.5v3h3M5.5 8.5h5M5.5 11h3.5"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.3"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                  <span className="connector-text">
                    <span className="settings-label">{s.name}</span>
                    <span className="settings-description">{s.description}</span>
                  </span>
                  <span className="knowledge-actions">
                    <button
                      type="button"
                      className="button secondary small"
                      aria-label={`Edit ${s.name}`}
                      disabled={busy}
                      onClick={() => void run(() => call("getSkill", s.slug).then(setOpen))}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className="button secondary small"
                      aria-label={`Delete ${s.name}`}
                      disabled={busy}
                      onClick={() => setDeleting(s)}
                    >
                      Delete
                    </button>
                  </span>
                </li>
              ),
            )}
          </ul>
        )}
      </div>
      {deleting && (
        <ConfirmDialog
          title={`Delete ${deleting.name}?`}
          text="Bots won't be able to use this skill any more."
          confirmLabel="Delete"
          busyLabel="Deleting…"
          danger
          busy={busy}
          error={undefined}
          onConfirm={() => {
            const slug = deleting.slug;
            void run(() => call("deleteSkill", slug)).then(() => {
              setDeleting(undefined);
              refresh();
            });
          }}
          onCancel={() => setDeleting(undefined)}
        />
      )}
    </>
  );
}

function SkillEditor({
  skill,
  busy,
  onSave,
  onCancel,
}: {
  skill: Skill;
  busy: boolean;
  onSave(draft: { name: string; description: string; instructions: string }): void;
  onCancel(): void;
}) {
  const [name, setName] = useState(skill.name);
  const [description, setDescription] = useState(skill.description);
  const [instructions, setInstructions] = useState(skill.instructions);
  const id = useId();
  const first = useRef<HTMLInputElement>(null);
  // The editor opens from its Edit button: typing goes straight in.
  useEffect(() => first.current?.focus(), []);
  const ready = name.trim() && description.trim() && instructions.trim();
  return (
    <form
      className="knowledge-editor"
      aria-label={`Edit ${skill.name}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) onSave({ name, description, instructions });
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          onCancel();
        }
      }}
    >
      <label className="settings-label" htmlFor={`${id}-name`}>
        Name
      </label>
      <input
        id={`${id}-name`}
        className="connector-input"
        maxLength={80}
        ref={first}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <label className="settings-label" htmlFor={`${id}-description`}>
        Description
      </label>
      <input
        id={`${id}-description`}
        className="connector-input"
        maxLength={300}
        value={description}
        onChange={(e) => setDescription(e.target.value)}
      />
      <label className="settings-label" htmlFor={`${id}-instructions`}>
        Instructions
      </label>
      <textarea
        id={`${id}-instructions`}
        className="connector-input knowledge-textarea connector-mono"
        rows={8}
        value={instructions}
        onChange={(e) => setInstructions(e.target.value)}
      />
      <span className="knowledge-actions">
        <button type="button" className="button secondary small" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="button primary small" disabled={busy || !ready}>
          Save
        </button>
      </span>
    </form>
  );
}
