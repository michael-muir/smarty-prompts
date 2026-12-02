// The Activity tab's Tasks and Helpers sections (issue 263): the bot's open tasks and to-dos, and its latest helpers.
import { useCallback, useEffect, useRef, useState } from "react";
import type { BotTask } from "../../../contracts/src/index.ts";
import { call } from "../gateway.ts";
import { type HelperRow, helpersFrom, splitTasks } from "./panel-state.ts";
import "./library.css";

/** How often tasks are read again while the bot works. */
const WHILE_RUNNING_MS = 3000;

export function BotActivity({ botId, running }: { botId: string; running: boolean }) {
  const [tasks, setTasks] = useState<BotTask[]>([]);
  const [helpers, setHelpers] = useState<HelperRow[]>([]);
  const [error, setError] = useState<string>();
  // Which read is latest: an answer for another bot, or an older read, is dropped.
  const reading = useRef(0);
  const refresh = useCallback(() => {
    const ticket = ++reading.current;
    Promise.all([call("listTasks", botId), call("transcript", botId, 0)]).then(
      ([list, entries]) => {
        if (reading.current !== ticket) return;
        setTasks(Array.isArray(list) ? list : []);
        setHelpers(Array.isArray(entries) ? helpersFrom(entries) : []);
        setError(undefined);
      },
      (err: unknown) => {
        if (reading.current !== ticket) return;
        console.warn(`Couldn't read ${botId}'s tasks:`, err);
        setError(err instanceof Error ? err.message : String(err));
      },
    );
  }, [botId]);

  // Read on open, while the bot works, and once more when it stops.
  useEffect(() => {
    refresh();
    if (!running) return;
    const timer = setInterval(refresh, WHILE_RUNNING_MS);
    return () => clearInterval(timer);
  }, [refresh, running]);

  const setState = async (task: BotTask, state: BotTask["state"]) => {
    try {
      const changed = await call("setTaskState", botId, task.id, state);
      setTasks((list) => list.map((t) => (t.id === changed.id ? changed : t)));
      setError(undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const { open, done } = splitTasks(tasks);
  return (
    <>
      {(open.length > 0 || done.length > 0 || error) && (
        <section className="panel-section" aria-label="Tasks">
          <div className="panel-heading-row">
            <h3 className="panel-heading">Tasks</h3>
          </div>
          <div className="panel-card">
            {error && <p className="activity-empty">Couldn't read the tasks: {error}</p>}
            <ul className="task-list">
              {[...open, ...done].map((t) => (
                <li key={t.id} className="task-row" data-state={t.state}>
                  <button
                    type="button"
                    className="task-check"
                    aria-pressed={t.state === "done"}
                    aria-label={t.state === "done" ? `Open ${t.title} again` : `Mark ${t.title} done`}
                    title={t.state === "done" ? "Open again" : "Mark done"}
                    onClick={() => void setState(t, t.state === "done" ? "open" : "done")}
                  >
                    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
                      <circle cx="8" cy="8" r="6.25" />
                      {t.state === "done" && <path d="M5.25 8.25l1.9 1.9 3.6-3.9" />}
                    </svg>
                  </button>
                  <span className="row-text">
                    <span className="row-title task-title">{t.title}</span>
                    {(t.kind === "todo" || t.note) && (
                      <span className="row-subtitle">
                        {[t.kind === "todo" ? "To-do" : "", t.note ?? ""].filter(Boolean).join(" · ")}
                      </span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}
      {helpers.length > 0 && (
        <section className="panel-section" aria-label="Helpers">
          <div className="panel-heading-row">
            <h3 className="panel-heading">Helpers</h3>
          </div>
          <div className="panel-card">
            <ul className="task-list">
              {helpers.map((h) => (
                <li key={h.id} className="panel-row">
                  <span className="row-text">
                    <span className="row-title task-title">{h.goal}</span>
                    <span className="row-subtitle">
                      {h.state === "finished" ? "Reported back" : h.state === "failed" ? "Failed" : "Stopped"}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}
    </>
  );
}
