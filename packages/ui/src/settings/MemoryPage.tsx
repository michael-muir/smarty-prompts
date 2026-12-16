// Settings › Memory (issue 262): what bots remember, to review, edit, share or delete, and memory on or off per bot.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { Memory, MemoryList, PublicBot } from "../../../contracts/src/index.ts";
import "../connectors/connectors.css";
import { call } from "../gateway.ts";
import { ConfirmDialog } from "../shell/BotMenu.tsx";
import { Row, Section, Switch } from "./controls.tsx";
import "./knowledge.css";
import { isProposed, PROPOSED_TEXT } from "../team/proposal-view.ts";
import { shownMemories } from "./knowledge.ts";

const SHARED = "shared";
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function MemoryPage({ bots }: { bots: readonly PublicBot[] }) {
  const [list, setList] = useState<MemoryList>();
  const [error, setError] = useState<string>();
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string>();
  const [deleting, setDeleting] = useState<Memory>();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string>();
  const reading = useRef(0);

  const refresh = useCallback(() => {
    const ticket = ++reading.current;
    call("listMemories")
      .then((l) => {
        if (reading.current !== ticket) return;
        setList(l);
        setError(undefined);
      })
      .catch((err: unknown) => {
        if (reading.current !== ticket) return;
        console.warn("Couldn't read the memories:", err);
        setError(`Couldn't read the memories: ${errorText(err)}`);
      });
  }, []);
  useEffect(refresh, [refresh]);

  /** Runs a change, then reads the list again; a failure shows above the list. */
  const change = async (work: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    setNote(undefined);
    try {
      await work();
      setError(undefined);
      return true;
    } catch (err) {
      // A member's share with a team bot waits for review (issue 402): a note, not an error.
      if (isProposed(err)) {
        setError(undefined);
        setNote(PROPOSED_TEXT);
        return true;
      }
      setError(errorText(err));
      return false;
    } finally {
      setBusy(false);
      refresh();
    }
  };

  if (!list) {
    return (
      <p className="settings-note" data-tone={error ? "error" : undefined}>
        {error ?? "Loading…"}
      </p>
    );
  }
  const owner = (botId: string) =>
    botId === SHARED ? "Shared with every bot" : (bots.find((b) => b.id === botId)?.name ?? "A deleted bot");
  const shown = shownMemories(list.memories, query);
  return (
    <>
      <p className="settings-note connectors-intro">
        Bots remember facts you tell them, like your preferences, to use in later chats. They never keep passwords or
        keys. Shared memories are seen by every bot.
      </p>
      {error && (
        <p className="settings-note connectors-intro" data-tone="error" role="alert">
          {error}
        </p>
      )}
      {note && (
        <p className="settings-note connectors-intro" role="status">
          {note}
        </p>
      )}
      <Section title="Remember things">
        {bots.map((b) => (
          <Row key={b.id} label={b.name} htmlFor={`memory-on-${b.id}`}>
            <Switch
              id={`memory-on-${b.id}`}
              checked={!list.off.includes(b.id)}
              disabled={busy}
              onChange={(on) => void change(() => call("setBotMemory", b.id, on))}
            />
          </Row>
        ))}
      </Section>
      <div className="knowledge-bar">
        <input
          type="search"
          className="connector-input"
          aria-label="Search memories"
          placeholder="Search memories"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <div className="settings-card">
        {list.memories.length === 0 ? (
          <p className="connector-empty">Nothing remembered yet. Tell a bot something to remember in chat.</p>
        ) : shown.length === 0 ? (
          <p className="connector-empty">Nothing matches.</p>
        ) : (
          <ul className="connector-list memory-list">
            {shown.map((m) =>
              editing === m.id ? (
                <li key={m.id} className="connector-row">
                  <MemoryEditor
                    memory={m}
                    busy={busy}
                    onCancel={() => setEditing(undefined)}
                    onSave={async (text) => {
                      if (await change(() => call("updateMemory", m.id, { text }))) setEditing(undefined);
                    }}
                  />
                </li>
              ) : (
                <li key={m.id} className="connector-row">
                  <span className="connector-text">
                    <span className="settings-label knowledge-text">{m.text}</span>
                    <span className="settings-description">
                      {owner(m.botId)}
                      {m.scope === "team" && " · Team"}
                    </span>
                  </span>
                  <span className="knowledge-actions">
                    <button
                      type="button"
                      className="button secondary small"
                      aria-label={`Edit "${m.text}"`}
                      disabled={busy}
                      onClick={() => setEditing(m.id)}
                    >
                      Edit
                    </button>
                    {m.scope !== "team" && bots.some((b) => b.id === m.botId && b.team) && (
                      <button
                        type="button"
                        className="button secondary small"
                        aria-label={`Share "${m.text}" with the team`}
                        disabled={busy}
                        onClick={() => void change(() => call("promoteMemories", m.botId, [m.id]))}
                      >
                        Share with team
                      </button>
                    )}
                    {m.botId !== SHARED && (
                      <button
                        type="button"
                        className="button secondary small"
                        aria-label={`Share "${m.text}" with every bot`}
                        disabled={busy}
                        onClick={() => void change(() => call("updateMemory", m.id, { shared: true }))}
                      >
                        Share
                      </button>
                    )}
                    <button
                      type="button"
                      className="button secondary small"
                      aria-label={`Delete "${m.text}"`}
                      disabled={busy}
                      onClick={() => setDeleting(m)}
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
          title="Delete this memory?"
          text={`"${deleting.text}" will be forgotten.`}
          confirmLabel="Delete"
          busyLabel="Deleting…"
          danger
          busy={busy}
          error={undefined}
          onConfirm={() => {
            const id = deleting.id;
            void change(() => call("deleteMemory", id)).then(() => setDeleting(undefined));
          }}
          onCancel={() => setDeleting(undefined)}
        />
      )}
    </>
  );
}

function MemoryEditor({
  memory,
  busy,
  onSave,
  onCancel,
}: {
  memory: Memory;
  busy: boolean;
  onSave(text: string): void;
  onCancel(): void;
}) {
  const [text, setText] = useState(memory.text);
  const id = useId();
  const first = useRef<HTMLTextAreaElement>(null);
  // The editor opens from its Edit button: typing goes straight in.
  useEffect(() => first.current?.focus(), []);
  return (
    <form
      className="knowledge-editor"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) onSave(text);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          onCancel();
        }
      }}
    >
      <label className="visually-hidden" htmlFor={id}>
        Memory
      </label>
      <textarea
        id={id}
        className="connector-input knowledge-textarea"
        rows={2}
        maxLength={1000}
        ref={first}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <span className="knowledge-actions">
        <button type="button" className="button secondary small" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="button primary small" disabled={busy || !text.trim()}>
          Save
        </button>
      </span>
    </form>
  );
}
