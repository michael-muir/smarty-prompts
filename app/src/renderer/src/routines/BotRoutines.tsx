// The bot panel's Routines section (#33): the bot's routines, an Add button, and a hint to ask the bot when it has
// none. Reads them when the panel opens and each time the bot finishes a run (it may have made one in chat).
import { useCallback, useEffect, useRef, useState } from "react";
import type { PublicRoutine } from "../../../../../server/src/types.ts";
import { call } from "../gateway.ts";
import { NewRoutineEditor, RoutineList } from "./RoutineList.tsx";

export function useRoutines(
  botId: string | undefined,
  refreshKey: unknown,
): {
  routines: PublicRoutine[] | undefined;
  error: string | undefined;
  refresh(): void;
} {
  const [routines, setRoutines] = useState<PublicRoutine[]>();
  const [error, setError] = useState<string>();
  // Which read is latest: a slow answer for another bot, or an older read, is dropped.
  const reading = useRef(0);
  const refresh = useCallback(() => {
    const ticket = ++reading.current;
    call("listRoutines", ...(botId === undefined ? [] : [botId]))
      .then((list) => {
        if (reading.current !== ticket) return;
        setRoutines(list);
        setError(undefined);
      })
      .catch((err: unknown) => {
        if (reading.current !== ticket) return;
        console.warn("Couldn't read the routines:", err);
        setError(err instanceof Error ? err.message : String(err));
      });
  }, [botId]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshKey is the reason to read again.
  useEffect(() => {
    refresh();
  }, [refresh, refreshKey]);
  return { routines, error, refresh };
}

export function BotRoutines({
  botId,
  botName,
  running,
}: {
  botId: string;
  botName: string;
  /** Whether the bot is working: when that ends, its routines are read again. */
  running: boolean;
}) {
  // Read again when a run ends, not when one starts.
  const [runsEnded, setRunsEnded] = useState(0);
  const wasRunning = useRef(running);
  useEffect(() => {
    if (wasRunning.current && !running) setRunsEnded((n) => n + 1);
    wasRunning.current = running;
  }, [running]);
  const { routines, error, refresh } = useRoutines(botId, runsEnded);
  const [adding, setAdding] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const name = useCallback(() => botName, [botName]);

  // Laid out as the panel's other sections.
  return (
    <section className="panel-section" aria-label="Routines">
      <div className="panel-heading-row">
        <h3 className="panel-heading">Routines</h3>
        <button
          ref={addButton}
          type="button"
          className="panel-action"
          aria-label="Add a routine"
          onClick={() => setAdding(true)}
        >
          Add
        </button>
      </div>
      <div className="panel-card">
        {routines && routines.length > 0 ? (
          <RoutineList routines={routines} botName={name} onChanged={refresh} />
        ) : (
          <p className="routine-empty">
            {error
              ? `Couldn't read the routines: ${error}`
              : routines
                ? `No routines yet. Ask ${botName} to set one up, or add one.`
                : "Loading…"}
          </p>
        )}
      </div>
      {adding && (
        <NewRoutineEditor
          botId={botId}
          botName={botName}
          onDone={(changed) => {
            setAdding(false);
            if (changed) refresh();
            requestAnimationFrame(() => addButton.current?.focus());
          }}
        />
      )}
    </section>
  );
}
