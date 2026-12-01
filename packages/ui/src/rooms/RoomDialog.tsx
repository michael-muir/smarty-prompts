// New group chat, or changing one (issue 37): a name, its bots (2 to 8), and which of them leads.
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import type { PublicBot, PublicRoom } from "../../../../../server/src/types.ts";
import "../connectors/connectors.css";
import { Avatar } from "../shell/Avatar.tsx";
import { MAX_BOTS, type RoomForm, roomProblems, toggleBot } from "./room-view.ts";
import "./rooms.css";

export function RoomDialog({
  bots,
  room,
  onSave,
  onClose,
}: {
  bots: readonly PublicBot[];
  /** The room to change; a new one when undefined. */
  room?: PublicRoom;
  /** Rejects with the gateway's reason, which the dialog shows. */
  onSave(form: RoomForm): Promise<void>;
  onClose(): void;
}) {
  const [form, setForm] = useState<RoomForm>(() => {
    if (!room) return { name: "", botIds: [], leadId: "" };
    // Bots deleted since the room was read are left out, and the lead with them.
    const botIds = room.botIds.filter((id) => bots.some((b) => b.id === id));
    return { name: room.name, botIds, leadId: botIds.includes(room.leadId) ? room.leadId : (botIds[0] ?? "") };
  });
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const dialog = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLInputElement>(null);
  const id = useId();
  const problems = roomProblems(form);
  const shown = tried ? problems : {};
  const chosen = bots.filter((b) => form.botIds.includes(b.id));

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
      await onSave({ ...form, name: form.name.trim() });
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
          "input:not(:disabled), select, button:not(:disabled):not([tabindex='-1'])",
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
        className="connector-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        onKeyDown={onKeyDown}
      >
        <div className="create-bot-header">
          <h2 id={`${id}-title`} className="create-bot-title">
            {room ? room.name : "New group chat"}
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
          <label className="connector-form-field">
            <span className="connector-form-label">Name</span>
            <input
              ref={first}
              className="connector-input"
              value={form.name}
              maxLength={60}
              placeholder="e.g. Trip planning"
              aria-invalid={shown.name !== undefined}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
            {shown.name && <span className="connector-error">{shown.name}</span>}
          </label>

          <fieldset className="connector-form-field">
            <legend className="connector-form-label">Bots (2 to {MAX_BOTS})</legend>
            <div className="room-bots">
              {bots.map((b) => (
                <label key={b.id} className="connector-check room-bot">
                  <input
                    type="checkbox"
                    checked={form.botIds.includes(b.id)}
                    onChange={(e) => setForm(toggleBot(form, b.id, e.target.checked))}
                  />
                  <Avatar avatar={b.avatar} size="small" botId={b.id} />
                  {b.name}
                </label>
              ))}
            </div>
            {shown.bots && <span className="connector-error">{shown.bots}</span>}
          </fieldset>

          <label className="connector-form-field">
            <span className="connector-form-label">Lead</span>
            <select
              className="connector-input"
              value={form.leadId}
              disabled={chosen.length === 0}
              onChange={(e) => setForm({ ...form, leadId: e.target.value })}
            >
              {chosen.length === 0 && <option value="">Pick the bots first</option>}
              {chosen.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
            <span className="connector-hint">
              The lead answers when you don't @mention anyone, and can hand the question to another bot.
            </span>
          </label>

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
          <button type="button" className="button primary" disabled={busy} onClick={() => void save()}>
            {busy ? "Saving…" : room ? "Save" : "Create"}
          </button>
        </div>
      </div>
    </div>
  );
}
