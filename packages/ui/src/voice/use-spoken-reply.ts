// Speaking the reply to a voice turn (#36): once the run the turn started has finished, its text is spoken with the
// bot's voice and speed. A new turn, a typed message or Stop stops what's playing.
import { useCallback, useEffect, useRef } from "react";
import type { TranscriptEntry } from "../../../contracts/src/index.ts";
import { call } from "../gateway.ts";
import { platform } from "../platform.ts";
import { speakable } from "./voice-state.ts";

/** The finished reply to the user entry `entryId`, or undefined while it's still coming (or there's none). */
export function replyTo(entries: readonly TranscriptEntry[], entryId: string): string | undefined {
  const asked = entries.find((e) => e.id === entryId);
  const runId = asked?.runId;
  if (!runId) return undefined;
  const run = entries.find((e) => e.id === runId);
  if (!run || run.body.kind !== "run" || run.body.state === "running") return undefined;
  if (run.body.state !== "finished") return "";
  return entries
    .flatMap((e) => (e.runId === runId && e.body.kind === "assistant_text" ? [e.body.text] : []))
    .join("\n\n")
    .trim();
}

export function useSpokenReply(botId: string, entries: readonly TranscriptEntry[]) {
  const waiting = useRef<string>(undefined);
  const playing = useRef<{ stop(): void }>(undefined);

  const stop = useCallback(() => {
    waiting.current = undefined;
    playing.current?.stop();
    playing.current = undefined;
  }, []);

  useEffect(() => {
    const entryId = waiting.current;
    const audio = platform().audio;
    if (!entryId || !audio) return;
    const text = replyTo(entries, entryId);
    if (text === undefined) return;
    waiting.current = undefined;
    if (!text) return;
    call("speak", speakable(text), botId).then(
      (spoken) => {
        playing.current?.stop();
        playing.current = audio.play(spoken.data, spoken.mimeType);
      },
      (err: unknown) => console.warn("Couldn't speak the reply:", err),
    );
  }, [entries, botId]);

  // Another bot, or leaving the chat: nothing keeps talking.
  useEffect(() => stop, [stop]);

  /** A voice turn was sent: speak its reply when it's done. */
  const awaitReply = useCallback((entryId: string) => {
    playing.current?.stop();
    waiting.current = entryId;
  }, []);

  return { awaitReply, stop };
}
