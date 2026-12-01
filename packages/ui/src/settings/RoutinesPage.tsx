// Settings › Routines (#33): every bot's routines, grouped by bot, with the same menu as in the bot panel.
import { useCallback, useState } from "react";
import type { PublicBot } from "../../../../../server/src/types.ts";
import { useRoutines } from "../routines/BotRoutines.tsx";
import { NewRoutineEditor, RoutineList } from "../routines/RoutineList.tsx";
import { Section } from "./controls.tsx";

export function RoutinesPage({ bots }: { bots: readonly PublicBot[] }) {
  const { routines, error, refresh } = useRoutines(undefined, null);
  const [adding, setAdding] = useState<PublicBot>();
  const name = useCallback((botId: string) => bots.find((b) => b.id === botId)?.name ?? "A deleted bot", [bots]);

  // Once read, the lists stay up when a later read fails (an editor on screen stays open); the error shows above them.
  if (!routines) {
    return (
      <p className="settings-note" data-tone={error ? "error" : undefined}>
        {error ? `Couldn't read the routines: ${error}` : "Loading…"}
      </p>
    );
  }
  const main = bots[0];
  return (
    <>
      <p className="settings-note routines-intro">
        Routines are tasks a bot does by itself, on a schedule or when a script calls its webhook. They run while
        SmartyPrompts is open; one that comes due while it's closed runs once when it opens.
      </p>
      {error && (
        <p className="settings-note routines-intro" data-tone="error" role="alert">
          Couldn't read the routines just now: {error}
        </p>
      )}
      {routines.length === 0 ? (
        <Section title="No routines yet">
          <div className="routine-empty-card">
            <p className="routine-empty">Ask a bot to set one up in chat, or add one here.</p>
            {main && (
              <button type="button" className="button secondary small" onClick={() => setAdding(main)}>
                Add a routine for {main.name}
              </button>
            )}
          </div>
        </Section>
      ) : (
        bots
          .filter((b) => routines.some((r) => r.botId === b.id))
          .map((b) => (
            <Section key={b.id} title={b.name}>
              <RoutineList routines={routines.filter((r) => r.botId === b.id)} botName={name} onChanged={refresh} />
            </Section>
          ))
      )}
      {adding && (
        <NewRoutineEditor
          botId={adding.id}
          botName={adding.name}
          onDone={(changed) => {
            setAdding(undefined);
            if (changed) refresh();
          }}
        />
      )}
    </>
  );
}
