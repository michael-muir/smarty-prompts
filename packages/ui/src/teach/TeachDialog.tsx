// Teach a task (issue 264): start, record, wait for the steps, review and save. The recording stays on the device and is
// deleted when the dialog closes, whichever way.
import { type KeyboardEvent, useCallback, useEffect, useId, useRef, useState } from "react";
import type { TeachInfo } from "../../../contracts/src/index.ts";
import type { ScreenFrames, ScreenRecording } from "../../../contracts/src/platform.ts";
import { call, callWithSignal } from "../gateway.ts";
import { platform } from "../platform.ts";
import { canSave, elapsed, type ReviewFields, reviewedDraft, stepsText, type TeachStep } from "./teach-state.ts";
import "./teach.css";

const FOCUSABLE = "input:not(:disabled), textarea:not(:disabled), button:not(:disabled)";
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function TeachDialog({
  botId,
  botName,
  info,
  onClose,
}: {
  botId: string;
  botName: string;
  /** Which model will see the frames, or why none can (from teachInfo). */
  info: TeachInfo;
  onClose(): void;
}) {
  const [step, setStep] = useState<TeachStep>("start");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string>();
  const [cutShort, setCutShort] = useState<string>();
  const [seconds, setSeconds] = useState(0);
  const [fields, setFields] = useState<ReviewFields>({ name: "", description: "", steps: "" });
  const [model, setModel] = useState(info.model ?? "");
  const [saved, setSaved] = useState("");
  const recording = useRef<ScreenRecording>(undefined);
  const frames = useRef<ScreenFrames>(undefined);
  const stepRef = useRef<TeachStep>("start");
  stepRef.current = step;
  const dialog = useRef<HTMLDivElement>(null);
  const id = useId();
  // Closed: answers that arrive after (a recording starting, a draft) are dropped, and a recording deleted.
  const closed = useRef(false);
  // Closing stops a draft under way, on the gateway too.
  const drafting = useRef<AbortController>(undefined);
  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
      drafting.current?.abort();
    };
  }, []);

  // Whichever way the dialog goes, the recording's files go with it.
  const discard = useCallback(() => {
    const r = recording.current;
    recording.current = undefined;
    frames.current = undefined;
    r?.discard().catch((err: unknown) => console.error("Couldn't delete the recording:", err));
  }, []);
  useEffect(() => discard, [discard]);

  const close = useCallback(() => {
    closed.current = true;
    drafting.current?.abort();
    discard();
    onClose();
  }, [discard, onClose]);

  // The elapsed time while recording.
  useEffect(() => {
    if (step !== "recording") return;
    const started = Date.now();
    setSeconds(0);
    const t = setInterval(() => setSeconds((Date.now() - started) / 1000), 500);
    return () => clearInterval(t);
  }, [step]);

  // Focus goes to each step's first control, so the keyboard follows along.
  // biome-ignore lint/correctness/useExhaustiveDependencies: step is the trigger: each step shows other controls.
  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    const first = el.querySelector<HTMLElement>("[data-autofocus]") ?? el.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? el).focus();
  }, [step]);

  const draft = useCallback(async () => {
    const f = frames.current;
    if (!f) return;
    setStep("drafting");
    setError(undefined);
    try {
      const controller = new AbortController();
      drafting.current = controller;
      const r = await callWithSignal(
        controller.signal,
        "teachDraft",
        botId,
        f.frames,
        f.mimeType,
        f.seconds,
        note.trim() || undefined,
      );
      if (closed.current) return;
      setModel(r.model);
      setFields({ name: r.draft.name, description: r.draft.description, steps: stepsText(r.draft.steps) });
      setStep("review");
    } catch (err) {
      if (closed.current) return;
      setError(message(err));
      setStep("failed");
    }
  }, [botId, note]);

  const stop = useCallback(async () => {
    const r = recording.current;
    if (!r || stepRef.current !== "recording") return;
    // At once, not on the next render: the pill's Stop and the bar's can come in the same tick.
    stepRef.current = "drafting";
    setStep("drafting");
    try {
      const f = await r.stop();
      frames.current = f;
      setCutShort(f.cutShort);
    } catch (err) {
      discard();
      setError(message(err));
      setStep("start");
      return;
    }
    await draft();
  }, [discard, draft]);

  const start = async () => {
    const record = platform().recordScreen;
    if (!record) return;
    setError(undefined);
    setCutShort(undefined);
    setStep("starting");
    try {
      const r = await record();
      if (closed.current) {
        r.discard().catch((err: unknown) => console.error("Couldn't delete the recording:", err));
        return;
      }
      recording.current = r;
      setStep("recording");
      r.onStopped(() => void stop());
    } catch (err) {
      if (closed.current) return;
      setError(message(err));
      setStep("start");
    }
  };

  const save = async () => {
    setStep("saving");
    setError(undefined);
    try {
      const r = await call("teachSave", botId, reviewedDraft(fields));
      discard();
      setSaved(r.name);
      setStep("saved");
    } catch (err) {
      setError(message(err));
      setStep("review");
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      // While saving the answer is on its way; while recording, Stop is the way out.
      if (step !== "saving" && step !== "recording" && step !== "starting") close();
    } else if (e.key === "Tab") {
      // Focus stays in the dialog.
      const controls = [...(dialog.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
      const at = controls.indexOf(document.activeElement as HTMLElement);
      e.preventDefault();
      if (!controls.length) return;
      controls[(at + (e.shiftKey ? -1 : 1) + controls.length) % controls.length]?.focus();
    }
  };

  // Recording: a small bar, so the person can see the app; the desktop also shows its own pill over other windows.
  if (step === "recording") {
    return (
      <div ref={dialog} className="teach-bar" role="status" aria-label="Recording the screen" onKeyDown={onKeyDown}>
        <span className="teach-dot" aria-hidden="true" />
        <span>Recording</span>
        <span className="teach-time">{elapsed(seconds)}</span>
        <button type="button" className="button small danger" data-autofocus onClick={() => void stop()}>
          Stop
        </button>
      </div>
    );
  }

  const busy = step === "drafting" || step === "saving" || step === "starting";
  return (
    <div className="dialog-scrim">
      <div
        ref={dialog}
        className="confirm-dialog teach-dialog"
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        aria-busy={busy || undefined}
        onKeyDown={onKeyDown}
      >
        {(step === "start" || step === "starting") && (
          <>
            <h2 id={`${id}-title`} className="confirm-title">
              Teach {botName} a task
            </h2>
            <p className="confirm-text">
              Do the task once while {botName} watches your screen. You'll get the steps as a skill to check before it's
              saved.
            </p>
            <p className="confirm-text teach-privacy">
              {info.model === null
                ? info.reason
                : `A few screenshots from the recording go to ${info.model} to write the steps. The recording stays on this computer and is deleted when you're done.`}
            </p>
            <label className="teach-label" htmlFor={`${id}-note`}>
              What's the task? <span className="teach-optional">(optional)</span>
            </label>
            <input
              id={`${id}-note`}
              className="teach-input"
              value={note}
              maxLength={2000}
              placeholder="Send the weekly sales report"
              onChange={(e) => setNote(e.target.value)}
            />
            {error && (
              <p className="confirm-error" role="alert">
                {error}
              </p>
            )}
            <div className="confirm-actions">
              <button type="button" className="button secondary" disabled={busy} onClick={close}>
                Cancel
              </button>
              <button
                type="button"
                className="button primary"
                disabled={info.model === null || busy}
                onClick={() => void start()}
              >
                {step === "starting" ? "Starting…" : "Start recording"}
              </button>
            </div>
          </>
        )}

        {step === "drafting" && (
          <>
            <h2 id={`${id}-title`} className="confirm-title">
              Writing the steps…
            </h2>
            <p className="confirm-text" role="status">
              {model ? `${model} is looking at your recording.` : "Looking at your recording."}
            </p>
            <div className="confirm-actions">
              {/* The gateway's model call finishes on its own; its answer is dropped. */}
              <button type="button" className="button secondary" data-autofocus onClick={close}>
                Cancel
              </button>
            </div>
          </>
        )}

        {step === "failed" && (
          <>
            <h2 id={`${id}-title`} className="confirm-title">
              The steps couldn't be written
            </h2>
            <p className="confirm-error" role="alert">
              {error}
            </p>
            <div className="confirm-actions">
              <button type="button" className="button secondary" onClick={close}>
                Discard
              </button>
              <button type="button" className="button primary" onClick={() => void draft()}>
                Try again
              </button>
            </div>
          </>
        )}

        {(step === "review" || step === "saving") && (
          <>
            <h2 id={`${id}-title`} className="confirm-title">
              Review the skill
            </h2>
            <p className="confirm-text">
              {`Check the steps${model ? ` ${model} wrote` : ""} and fix anything it got wrong.`} Saved skills can be
              used by all your bots.
            </p>
            {cutShort && (
              <p className="confirm-error" role="alert">
                The recording ended early: {cutShort}
              </p>
            )}
            <label className="teach-label" htmlFor={`${id}-name`}>
              Name
            </label>
            <input
              id={`${id}-name`}
              className="teach-input"
              value={fields.name}
              maxLength={64}
              disabled={busy}
              onChange={(e) => setFields({ ...fields, name: e.target.value })}
            />
            <label className="teach-label" htmlFor={`${id}-description`}>
              When to use it
            </label>
            <textarea
              id={`${id}-description`}
              className="teach-input teach-steps"
              value={fields.description}
              rows={2}
              maxLength={300}
              disabled={busy}
              onChange={(e) => setFields({ ...fields, description: e.target.value })}
            />
            <label className="teach-label" htmlFor={`${id}-steps`}>
              Steps <span className="teach-optional">(one a line)</span>
            </label>
            <textarea
              id={`${id}-steps`}
              className="teach-input teach-steps"
              value={fields.steps}
              rows={8}
              disabled={busy}
              onChange={(e) => setFields({ ...fields, steps: e.target.value })}
            />
            {error && (
              <p className="confirm-error" role="alert">
                {error}
              </p>
            )}
            <div className="confirm-actions">
              <button type="button" className="button secondary" disabled={busy} onClick={close}>
                Discard
              </button>
              <button
                type="button"
                className="button primary"
                disabled={busy || !canSave(fields)}
                onClick={() => void save()}
              >
                {step === "saving" ? "Saving…" : "Save skill"}
              </button>
            </div>
          </>
        )}

        {step === "saved" && (
          <>
            <h2 id={`${id}-title`} className="confirm-title">
              Skill saved
            </h2>
            <p className="confirm-text" role="status">
              {botName} can now use “{saved}”. The recording has been deleted.
            </p>
            <div className="confirm-actions">
              <button type="button" className="button primary" onClick={close}>
                Done
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
