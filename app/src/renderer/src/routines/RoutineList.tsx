// A list of routines (#33) with what each row does: its ⋯ menu (Run now, Edit, Pause or Resume, Delete), the delete
// confirmation, and the editor. The bot panel shows one bot's; Settings › Routines shows every bot's, grouped.
import { type ReactNode, useCallback, useRef, useState } from "react";
import type { PublicRoutine } from "../../../../../server/src/types.ts";
import { call } from "../gateway.ts";
import { ConfirmDialog } from "../shell/BotMenu.tsx";
import { PopupMenu } from "../shell/PopupMenu.tsx";
import { RoutineEditor } from "./RoutineEditor.tsx";
import { formToChange, formToNew, type RoutineForm, routineSubtitle } from "./routine-form.ts";
import "./routines.css";

type Action = "run" | "edit" | "pause" | "resume" | "delete";

const ICONS: Record<Action, ReactNode> = {
  run: <path d="M5 3.5v9l7-4.5z" />,
  edit: <path d="M10.5 3l2.5 2.5L6 12.5H3.5V10zM9 4.5l2.5 2.5" />,
  pause: <path d="M5.5 3.5v9M10.5 3.5v9" />,
  resume: <path d="M5 3.5v9l7-4.5z" />,
  delete: <path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5M7 7v4M9 7v4" />,
};

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** What a list needs from where it's shown: whose routines, refreshing after a change, and saying what went wrong. */
export interface RoutineListProps {
  routines: readonly PublicRoutine[];
  /** Bot names by id, for the editor's question and the confirmation. */
  botName(botId: string): string;
  /** Read the routines again, after a change here. */
  onChanged(): void;
  now?: () => number;
}

export function RoutineList({ routines, botName, onChanged, now = Date.now }: RoutineListProps) {
  const [menu, setMenu] = useState<{ routine: PublicRoutine; at: { x: number; y: number } }>();
  const [editing, setEditing] = useState<PublicRoutine>();
  const [deleting, setDeleting] = useState<PublicRoutine>();
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string>();
  const [error, setError] = useState<string>();
  const [note, setNote] = useState<string>();
  const opener = useRef<HTMLButtonElement | null>(null);

  const act = useCallback(
    async (routine: PublicRoutine, action: Action) => {
      setError(undefined);
      setNote(undefined);
      try {
        if (action === "run") {
          await call("runRoutine", routine.botId, routine.id);
          setNote(`${routine.name} is running in ${botName(routine.botId)}'s chat.`);
        } else if (action === "pause" || action === "resume") {
          await call("updateRoutine", routine.botId, routine.id, { paused: action === "pause" });
        }
      } catch (err) {
        setError(message(err));
      }
      onChanged();
    },
    [botName, onChanged],
  );

  const choose = (action: Action) => {
    const routine = menu?.routine;
    setMenu(undefined);
    if (!routine) return;
    if (action === "edit") setEditing(routine);
    else if (action === "delete") {
      setDeleteError(undefined);
      setDeleting(routine);
    } else void act(routine, action);
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    setDeleteBusy(true);
    setDeleteError(undefined);
    try {
      await call("deleteRoutine", deleting.botId, deleting.id);
      setDeleting(undefined);
      onChanged();
      requestAnimationFrame(() => opener.current?.focus());
    } catch (err) {
      setDeleteError(message(err));
    } finally {
      setDeleteBusy(false);
    }
  };

  const save = async (saved: PublicRoutine, form: RoutineForm) => {
    const change = formToChange(form, saved);
    const result =
      Object.keys(change).length === 0 ? saved : await call("updateRoutine", saved.botId, saved.id, change);
    onChanged();
    return result;
  };

  return (
    <>
      <ul className="routine-list">
        {routines.map((r) => (
          <li key={r.id} className="panel-row routine-row" data-paused={r.paused || undefined}>
            <span className="row-text">
              <span className="row-title routine-name">{r.name}</span>
              <span className="row-subtitle">{routineSubtitle(r, now())}</span>
            </span>
            <button
              type="button"
              className="icon-button routine-more"
              aria-label={`${r.name}: more`}
              title="More"
              aria-haspopup="menu"
              aria-expanded={menu?.routine.id === r.id}
              onClick={(e) => {
                const box = e.currentTarget.getBoundingClientRect();
                opener.current = e.currentTarget;
                setMenu(
                  menu?.routine.id === r.id ? undefined : { routine: r, at: { x: box.right - 180, y: box.bottom + 4 } },
                );
              }}
            >
              <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
                <circle cx="3.5" cy="8" r="1.2" fill="currentColor" />
                <circle cx="8" cy="8" r="1.2" fill="currentColor" />
                <circle cx="12.5" cy="8" r="1.2" fill="currentColor" />
              </svg>
            </button>
          </li>
        ))}
      </ul>
      {(error || note) && (
        <p className="routine-status" role={error ? "alert" : "status"} data-tone={error ? "error" : undefined}>
          {error ?? note}
        </p>
      )}
      {menu && (
        <PopupMenu<Action>
          label={menu.routine.name}
          items={[
            { key: "run", label: "Run now", icon: ICONS.run },
            { key: "edit", label: "Edit", icon: ICONS.edit },
            menu.routine.paused
              ? { key: "resume", label: "Resume", icon: ICONS.resume }
              : { key: "pause", label: "Pause", icon: ICONS.pause },
            { key: "delete", label: "Delete", icon: ICONS.delete, danger: true, startsGroup: true },
          ]}
          at={menu.at}
          opener={opener}
          onSelect={choose}
          onClose={(restore) => {
            setMenu(undefined);
            if (restore) opener.current?.focus();
          }}
        />
      )}
      {editing && (
        <RoutineEditor
          botName={botName(editing.botId)}
          saved={editing}
          onSave={(form) => save(editing, form)}
          onClose={() => {
            setEditing(undefined);
            requestAnimationFrame(() => opener.current?.focus());
          }}
          now={now}
        />
      )}
      {deleting && (
        <ConfirmDialog
          title={`Delete ${deleting.name}?`}
          text={`${botName(deleting.botId)} stops doing it${deleting.webhook ? ", and its webhook URL stops working" : ""}. Its runs stay in the chat.`}
          confirmLabel="Delete"
          busyLabel="Deleting…"
          danger
          busy={deleteBusy}
          error={deleteError}
          onConfirm={() => void confirmDelete()}
          onCancel={() => {
            setDeleting(undefined);
            requestAnimationFrame(() => opener.current?.focus());
          }}
        />
      )}
    </>
  );
}

/** The editor for a new routine of `botId`, as the Add buttons open it. */
export function NewRoutineEditor({
  botId,
  botName,
  onDone,
  now,
}: {
  botId: string;
  botName: string;
  /** Closed; `changed` when a routine was made. */
  onDone(changed: boolean): void;
  now?: () => number;
}) {
  const made = useRef(false);
  return (
    <RoutineEditor
      botName={botName}
      onSave={async (form) => {
        const routine = await call("createRoutine", botId, formToNew(form));
        made.current = true;
        return routine;
      }}
      onClose={() => onDone(made.current)}
      {...(now ? { now } : {})}
    />
  );
}
