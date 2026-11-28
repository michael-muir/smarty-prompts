// The live view of a bot's computer (issue 107): its desktop over VNC (noVNC), watching only until the user takes control,
// as in the reference (reference/screens/42-bot-computer.png). Opening wakes the computer; closing ends the view.
import RFB from "@novnc/novnc";
import { type KeyboardEvent, useEffect, useReducer, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { call } from "../gateway.ts";
import { nextPhase, phaseText, type ViewEvent, type ViewPhase } from "./computer-state.ts";
import "./computer.css";

const reduce = (phase: ViewPhase, event: ViewEvent): ViewPhase => nextPhase(phase, event);

/** How often an open view tells the gateway its computer is in use (sleep checks every minute). */
const TOUCH_EVERY_MS = 2 * 60_000;

export function ComputerView({
  botId,
  botName,
  existed,
  onClose,
}: {
  botId: string;
  botName: string;
  /** Whether the container exists already (waking) or is made now (setting up). */
  existed: boolean;
  onClose(): void;
}) {
  const screen = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const rfb = useRef<RFB | undefined>(undefined);
  const [phase, dispatch] = useReducer(reduce, { phase: existed ? "waking" : "creating" });
  const [controlling, setControlling] = useState(false);
  // Another try ("Wake" or "Try again") runs the effect again.
  const [attempt, setAttempt] = useState(0);

  useEffect(() => closeButton.current?.focus(), []);

  // While the view shows the desktop the computer isn't idle: it mustn't fall asleep under the user (issue 29).
  const showing = phase.phase === "settled";
  useEffect(() => {
    if (!showing) return;
    const touch = () =>
      call("touchBotComputer", botId).catch((err: unknown) => console.warn("Couldn't keep the computer awake:", err));
    touch();
    const timer = setInterval(touch, TOUCH_EVERY_MS);
    return () => clearInterval(timer);
  }, [botId, showing]);

  useEffect(() => {
    let live = true;
    dispatch({ type: "wake", existed: existed || attempt > 0 });
    setControlling(false);
    call("wakeBotComputer", botId).then(
      (status) => {
        const target = screen.current;
        if (!live || !target) return;
        if (status.kind !== "container" || !status.desktop) {
          dispatch({ type: "failed", reason: "This bot's computer has no desktop." });
          return;
        }
        dispatch({ type: "woken" });
        const client = new RFB(target, status.desktop.url, { credentials: { password: status.desktop.password } });
        client.viewOnly = true;
        client.scaleViewport = true;
        client.focusOnClick = false;
        client.background = "transparent";
        client.addEventListener("connect", () => live && dispatch({ type: "connected" }));
        client.addEventListener("disconnect", (e) => {
          const clean = (e as CustomEvent<{ clean?: boolean }>).detail?.clean === true;
          if (live) dispatch({ type: "disconnected", clean });
        });
        client.addEventListener("securityfailure", () => {
          if (live) dispatch({ type: "failed", reason: "The desktop didn't accept its password." });
        });
        rfb.current = client;
      },
      (err: unknown) => {
        if (live) dispatch({ type: "failed", reason: err instanceof Error ? err.message : String(err) });
      },
    );
    return () => {
      live = false;
      rfb.current?.disconnect();
      rfb.current = undefined;
    };
  }, [botId, existed, attempt]);

  // Taking control hands keys and mouse to the desktop and focuses it; watching takes them back.
  useEffect(() => {
    const client = rfb.current;
    if (!client) return;
    client.viewOnly = !controlling;
    client.focusOnClick = controlling;
    if (controlling) client.focus();
    else client.blur();
  }, [controlling]);

  // Escape closes while watching, wherever focus is (a click on the desktop leaves it on the page). While in control,
  // Escape belongs to the desktop; the user presses "Watching" first.
  useEffect(() => {
    if (controlling) return;
    const onEscape = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      onClose();
    };
    document.addEventListener("keydown", onEscape);
    return () => document.removeEventListener("keydown", onEscape);
  }, [controlling, onClose]);

  // Tab stays in the dialog: its controls, round and round.
  const dialog = useRef<HTMLDivElement>(null);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Tab") return;
    const items = [...(dialog.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
    const first = items[0];
    const last = items[items.length - 1];
    if (!first || !last) return;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const text = phaseText(phase);
  return createPortal(
    <div
      ref={dialog}
      className="computer-view"
      role="dialog"
      aria-modal="true"
      aria-label={`${botName}'s computer`}
      onKeyDown={onKeyDown}
    >
      <div className="computer-view-top">
        <button ref={closeButton} type="button" className="computer-view-close" aria-label="Close" onClick={onClose}>
          <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3 13l4-4M7 9H4M7 9v3M13 3l-4 4M9 7h3M9 7V4" />
          </svg>
        </button>
      </div>
      <div className="computer-view-screen" data-phase={phase.phase}>
        <div ref={screen} className="computer-view-desktop" />
        {text && (
          <div className="computer-view-status" role="status">
            <p>{text}</p>
            {(phase.phase === "asleep" || phase.phase === "failed") && (
              <button type="button" className="button secondary small" onClick={() => setAttempt((n) => n + 1)}>
                {phase.phase === "asleep" ? "Wake" : "Try again"}
              </button>
            )}
          </div>
        )}
      </div>
      <fieldset className="computer-view-controls">
        <legend className="visually-hidden">Control of the computer</legend>
        <button
          type="button"
          className="computer-view-choice"
          aria-pressed={!controlling}
          onClick={() => setControlling(false)}
        >
          <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z" />
            <circle cx="8" cy="8" r="2" />
          </svg>
          Watching
        </button>
        <button
          type="button"
          className="computer-view-choice"
          aria-pressed={controlling}
          disabled={phase.phase !== "settled"}
          onClick={() => setControlling(true)}
        >
          Take control
        </button>
      </fieldset>
    </div>,
    document.body,
  );
}
