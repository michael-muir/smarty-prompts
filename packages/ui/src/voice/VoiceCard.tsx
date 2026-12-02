// The bot panel's Voice chat card (#36): a Voice row (voice and speed) and a Language row, each opening its popover
// (reference/screens/33-voice.png and 34-language.png). Voices and languages come from the speech provider.
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import type { VoiceLanguage, VoiceOption } from "../../../client/src/gateway-client.ts";
import type { BotVoice, PublicBot } from "../../../contracts/src/index.ts";
import { call } from "../gateway.ts";
import { platform } from "../platform.ts";
import {
  clampSpeed,
  languageLabel,
  MAX_SPEED,
  MIN_SPEED,
  SPEED_STEP,
  speedLabel,
  voiceRowLabel,
} from "./voice-state.ts";
import "./voice.css";

type Open = "voice" | "language" | undefined;

export function VoiceCard({ bot, languages }: { bot: PublicBot; languages: readonly VoiceLanguage[] }) {
  const [voices, setVoices] = useState<VoiceOption[]>([]);
  // The latest choice: shown at once, while the save is on its way.
  const [chosen, setChosen] = useState<BotVoice>(bot.voice ?? {});
  const [open, setOpen] = useState<Open>();
  const [error, setError] = useState<string>();
  const voiceRow = useRef<HTMLButtonElement>(null);
  const languageRow = useRef<HTMLButtonElement>(null);
  const playing = useRef<{ stop(): void }>(undefined);

  // biome-ignore lint/correctness/useExhaustiveDependencies: another bot starts from its own settings.
  useEffect(() => {
    setChosen(bot.voice ?? {});
    setOpen(undefined);
  }, [bot.id]);

  useEffect(() => {
    let live = true;
    call("voiceVoices").then(
      (list) => live && setVoices(list.voices),
      (err: unknown) => live && setError(err instanceof Error ? err.message : String(err)),
    );
    return () => {
      live = false;
      playing.current?.stop();
    };
  }, []);

  const save = (change: BotVoice) => {
    const next = { ...chosen, ...change };
    setChosen(next);
    call("updateBot", bot.id, { voice: next }).catch((err: unknown) =>
      setError(err instanceof Error ? err.message : String(err)),
    );
  };

  const preview = async (voice: VoiceOption) => {
    const audio = platform().audio;
    if (!audio) return;
    playing.current?.stop();
    try {
      const spoken = await call("speak", `Hi, I'm ${bot.name}.`, undefined, voice.id, chosen.speed ?? 1);
      playing.current = audio.play(spoken.data, spoken.mimeType);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const close = () => {
    const back = open === "voice" ? voiceRow : languageRow;
    setOpen(undefined);
    requestAnimationFrame(() => back.current?.focus());
  };
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === "Escape" && open) {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };

  const speed = chosen.speed ?? 1;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape closes the popover from anywhere inside the card.
    <div className="voice-card" onKeyDown={onKeyDown}>
      <button
        ref={voiceRow}
        type="button"
        className="panel-row panel-row-button"
        aria-haspopup="dialog"
        aria-expanded={open === "voice"}
        onClick={() => setOpen(open === "voice" ? undefined : "voice")}
      >
        <span className="row-title">Voice</span>
        <span className="voice-value">{voiceRowLabel(voices, chosen.voice, speed)}</span>
      </button>
      <button
        ref={languageRow}
        type="button"
        className="panel-row panel-row-button"
        aria-haspopup="listbox"
        aria-expanded={open === "language"}
        onClick={() => setOpen(open === "language" ? undefined : "language")}
      >
        <span className="row-title">Language</span>
        <span className="voice-value">{languageLabel(languages, chosen.language)}</span>
      </button>
      {error && (
        <p className="voice-error" role="alert">
          {error}
        </p>
      )}

      {open === "voice" && (
        <div className="voice-popover" role="dialog" aria-label="Voice and speed">
          <label className="voice-speed">
            <span>Speed</span>
            <input
              type="range"
              min={MIN_SPEED}
              max={MAX_SPEED}
              step={SPEED_STEP}
              value={speed}
              aria-valuetext={speedLabel(speed)}
              // biome-ignore lint/a11y/noAutofocus: the popover opens to adjust; focus goes into it.
              autoFocus
              onChange={(e) => save({ speed: clampSpeed(Number(e.target.value)) })}
            />
            <span className="voice-speed-value">{speedLabel(speed)}</span>
          </label>
          {voices.length === 0 ? (
            <p className="voice-empty">No voices yet. Start the speech server, or add voices to it.</p>
          ) : (
            <fieldset className="voice-grid" aria-label="Voices">
              {voices.map((v) => (
                <div key={v.id} className="voice-tile" data-selected={v.id === chosen.voice || undefined}>
                  <button
                    type="button"
                    aria-pressed={v.id === chosen.voice}
                    className="voice-pick"
                    onClick={() => save({ voice: v.id })}
                  >
                    <span className="voice-name">{v.name}</span>
                    {v.description && <span className="voice-description">{v.description}</span>}
                  </button>
                  <button
                    type="button"
                    className="voice-play icon-button"
                    aria-label={`Play ${v.name}`}
                    title={`Play ${v.name}`}
                    onClick={() => void preview(v)}
                  >
                    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
                      <path
                        d="M5 3.5v9l7-4.5z"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.4"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </button>
                </div>
              ))}
            </fieldset>
          )}
        </div>
      )}

      {open === "language" && (
        <div className="voice-popover voice-languages" role="listbox" aria-label="Language">
          {[{ code: "auto", name: "Auto-detect" }, ...languages.filter((l) => l.code !== "auto")].map((l, i) => {
            const selected = (chosen.language ?? "auto") === l.code;
            return (
              <button
                key={l.code}
                type="button"
                role="option"
                aria-selected={selected}
                className="voice-language"
                // biome-ignore lint/a11y/noAutofocus: the list opens on the chosen language.
                autoFocus={selected || (i === 0 && !chosen.language)}
                onClick={() => {
                  save({ language: l.code });
                  close();
                }}
              >
                <span>{l.name}</span>
                {selected && (
                  <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
                    <path
                      d="M3.5 8.5l3 3 6-7"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                    />
                  </svg>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
