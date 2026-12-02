// The Library tab (issue 263): what the bot made, pinned first, each one opening full screen in the viewer.
import { useCallback, useEffect, useRef, useState } from "react";
import type { LibraryItem } from "../../../contracts/src/index.ts";
import { call } from "../gateway.ts";
import { PageViewer } from "./PageViewer.tsx";
import { KIND_LABEL, sortLibrary } from "./panel-state.ts";
import "./library.css";

const dateOf = (at: number) => new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });

export function BotLibrary({ botId, running }: { botId: string; running: boolean }) {
  const [items, setItems] = useState<LibraryItem[]>();
  const [error, setError] = useState<string>();
  const [open, setOpen] = useState<LibraryItem>();
  const opener = useRef<HTMLButtonElement | null>(null);
  const reading = useRef(0);
  const refresh = useCallback(() => {
    const ticket = ++reading.current;
    call("listLibrary", botId).then(
      (list) => {
        if (reading.current !== ticket) return;
        setItems(Array.isArray(list) ? list : []);
        setError(undefined);
      },
      (err: unknown) => {
        if (reading.current !== ticket) return;
        console.warn(`Couldn't read ${botId}'s Library:`, err);
        setError(err instanceof Error ? err.message : String(err));
      },
    );
  }, [botId]);
  // Read on open, and again when a run ends (the bot may have saved something).
  // biome-ignore lint/correctness/useExhaustiveDependencies: running is the reason to read again.
  useEffect(() => {
    refresh();
  }, [refresh, running]);

  const pin = async (item: LibraryItem) => {
    try {
      const changed = await call("pinLibraryItem", botId, item.id, !item.pinned);
      setItems((list) => sortLibrary((list ?? []).map((i) => (i.id === changed.id ? changed : i))));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  if (error && !items) return <p className="library-empty">Couldn't read the Library: {error}</p>;
  if (!items) return <p className="library-empty">Loading…</p>;
  if (items.length === 0) return <p className="library-empty">Pages, files, and apps this Bot makes show up here</p>;
  return (
    <section className="panel-section" aria-label="Library">
      {error && <p className="activity-empty">{error}</p>}
      <div className="panel-card">
        <ul className="library-list">
          {items.map((item) => (
            <li key={item.id} className="panel-row library-row">
              <span className="library-kind" data-kind={item.kind} aria-hidden="true">
                <KindIcon kind={item.kind} />
              </span>
              <button
                type="button"
                className="library-open"
                aria-haspopup="dialog"
                onClick={(e) => {
                  opener.current = e.currentTarget;
                  setOpen(item);
                }}
              >
                <span className="row-text">
                  <span className="row-title task-title">{item.title}</span>
                  <span className="row-subtitle">
                    {KIND_LABEL[item.kind]} · {dateOf(item.updatedAt)}
                  </span>
                </span>
              </button>
              <button
                type="button"
                className="library-pin"
                aria-pressed={item.pinned}
                aria-label={item.pinned ? `Unpin ${item.title}` : `Pin ${item.title}`}
                title={item.pinned ? "Unpin" : "Pin"}
                onClick={() => void pin(item)}
              >
                <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M6 2.5h4l-.5 4 2 2v1h-7v-1l2-2zM8 9.5v4" />
                </svg>
              </button>
            </li>
          ))}
        </ul>
      </div>
      {open && (
        <PageViewer
          botId={botId}
          item={open}
          onChange={(changed) => setItems((list) => (list ?? []).map((i) => (i.id === changed.id ? changed : i)))}
          onClose={() => {
            setOpen(undefined);
            const back = opener.current;
            requestAnimationFrame(() => back?.focus());
          }}
        />
      )}
    </section>
  );
}

function KindIcon({ kind }: { kind: LibraryItem["kind"] }) {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      {kind === "app" ? (
        <path d="M2.5 3.5h11v9h-11zM2.5 6h11M5 9l1.5 1.5L5 12" />
      ) : kind === "page" ? (
        <path d="M2.5 3.5h11v9h-11zM2.5 6h11M4.5 4.75h.01M6 4.75h.01" />
      ) : (
        <path d="M4 1.75h5l3 3v9.5H4zM9 1.75v3h3M6 8h4M6 10.5h4" />
      )}
    </svg>
  );
}
