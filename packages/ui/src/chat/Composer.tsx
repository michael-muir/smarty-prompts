// The message composer: a growing text field and one round button that sends, or stops the running reply.
import {
  type FormEvent,
  type KeyboardEvent,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { AudioRecording } from "../../../contracts/src/platform.ts";
import { call } from "../gateway.ts";
import { platform } from "../platform.ts";
import { applyMention, mentionQuery, suggestions } from "../rooms/room-view.ts";
import { PopupMenu } from "../shell/PopupMenu.tsx";
import "../teach/teach.css";
import { composerAction } from "../voice/voice-state.ts";
import "../voice/voice.css";
import { draftFor, primaryButton, saveDraft, shouldSend } from "./composer-state.ts";
import { browse, browsingFor, historyFor, onEdge, remember, setBrowsing } from "./prompt-history.ts";

export function Composer({
  draftKey,
  placeholder,
  busy,
  onSend,
  onStop,
  onEscape,
  fill,
  onFilled,
  sendWithCtrlEnter = false,
  spellcheck = true,
  mentions,
  voice,
  teach,
}: {
  /** Whose unsent text this is: a bot's chat, or one of its threads. */
  draftKey: string;
  /** Also the field's name for screen readers ("Message Nova"). */
  placeholder: string;
  busy: boolean;
  /** Escape in an empty field (leaves a thread). */
  onEscape?(): void;
  /** Text to put in the field (a rolled-back message), after any draft; `n` makes the same text count again. */
  fill?: { text: string; n: number };
  /** The fill was used: it mustn't come back in the next composer shown (another thread's, say). */
  onFilled?(): void;
  /** The "Send with Ctrl+Enter" setting. */
  sendWithCtrlEnter?: boolean;
  spellcheck?: boolean;
  /** In a group chat (issue 37): the bots @ suggests while typing. */
  mentions?: readonly { id: string; name: string }[];
  /** Rejects when the send fails; the draft is kept so nothing typed is lost. */
  onSend(text: string): Promise<void>;
  onStop(): Promise<void>;
  /**
   * Voice chat (#36), when this device and the gateway have it: the mic dictates into the draft (in `language`),
   * and with `turn`, the round button records a voice turn while the draft is empty.
   */
  voice?: { language?: string; turn?(audio: { data: Uint8Array; mimeType: string }): Promise<void> };
  /** Teach a task (issue 264), where this device and the gateway can: a + button with its menu. */
  teach?: { onOpen(): void; button: RefObject<HTMLButtonElement | null> };
}) {
  const [draft, setDraft] = useState(() => draftFor(draftKey));
  // A ref as well as state: a second Enter in the same tick must already see the first send.
  const sendingNow = useRef(false);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  // Prompt history (issue 121): a recalled prompt waiting for its caret.
  const caretToEnd = useRef(false);
  // @ suggestions (issue 37): where the caret is, which one is picked, an @ the user waved away with Escape, and
  // where the caret goes after a name is put in.
  const [caret, setCaret] = useState(0);
  const [picked, setPicked] = useState(0);
  const [dismissed, setDismissed] = useState<number>();
  const caretAt = useRef<number | undefined>(undefined);
  const listId = useId();
  const query = mentions ? mentionQuery(draft, caret) : undefined;
  const offered = query && query.start !== dismissed && mentions ? suggestions(mentions, query.query) : [];
  const current = offered[Math.min(picked, offered.length - 1)];

  // An @ waved away or picked is forgotten once it's gone (deleted, or the message sent).
  useEffect(() => {
    if (dismissed !== undefined && draft[dismissed] !== "@") setDismissed(undefined);
  }, [draft, dismissed]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: draft is the trigger: the caret moves once it's shown.
  useLayoutEffect(() => {
    const el = field.current;
    if (caretAt.current === undefined || !el) return;
    el.setSelectionRange(caretAt.current, caretAt.current);
    setCaret(caretAt.current);
    caretAt.current = undefined;
  }, [draft]);

  /** Puts the picked bot's name in place of the typed @. */
  const pick = (name: string) => {
    if (!query) return;
    const next = applyMention(draft, query.start, caret, name);
    caretAt.current = next.caret;
    update(next.text);
    setPicked(0);
    // Picked: closed until the next @, so Enter now sends rather than picks a longer name ("Nova" in "Nova Pro").
    setDismissed(query.start);
    field.current?.focus();
  };

  // A recalled prompt is edited from its end, as in a terminal.
  useLayoutEffect(() => {
    const el = field.current;
    if (!caretToEnd.current || !el) return;
    caretToEnd.current = false;
    el.setSelectionRange(draft.length, draft.length);
  }, [draft]);

  // A finished run makes Stop available again for the next one.
  useEffect(() => {
    if (!busy) setStopping(false);
  }, [busy]);

  // A rolled-back message comes back to be edited. Text already being written stays first, the message after it:
  // the gateway has hidden the message, so this is the only place its text is left.
  useEffect(() => {
    if (!fill) return;
    setDraft((current) => {
      const next = current.trim() === "" ? fill.text : `${current.trimEnd()}\n\n${fill.text}`;
      saveDraft(draftKey, next);
      return next;
    });
    field.current?.focus();
    onFilled?.();
  }, [fill, draftKey, onFilled]);

  const button = primaryButton({ draft, busy, sending, stopping });
  const kind = composerAction({ draft, busy, voice: voice?.turn !== undefined });

  // A recording under way (#36): dictation into the draft, or a voice turn.
  const [recording, setRecording] = useState<"dictate" | "turn">();
  const [listening, setListening] = useState(false);
  const recorder = useRef<AudioRecording>(undefined);
  useEffect(() => () => recorder.current?.cancel(), []);
  const toggleRecording = async (mode: "dictate" | "turn") => {
    const audio = platform().audio;
    if (!audio || !voice) return;
    if (!recording) {
      try {
        recorder.current = await audio.record();
        setRecording(mode);
      } catch (err) {
        console.warn("Couldn't start the microphone:", err);
      }
      return;
    }
    const r = recorder.current;
    const was = recording;
    recorder.current = undefined;
    setRecording(undefined);
    if (!r || was !== mode) {
      r?.cancel();
      return;
    }
    setListening(true);
    try {
      const clip = await r.stop();
      if (mode === "turn") await voice.turn?.(clip);
      else {
        const { text } = await call("transcribe", clip.data, clip.mimeType, voice.language);
        if (text.trim()) {
          setDraft((current) => {
            const next = current.trim() ? `${current.trimEnd()} ${text.trim()}` : text.trim();
            saveDraft(draftKey, next);
            return next;
          });
        }
      }
    } catch (err) {
      console.warn("Voice didn't go through:", err);
    } finally {
      setListening(false);
      field.current?.focus();
    }
  };

  const update = (text: string) => {
    setDraft(text);
    saveDraft(draftKey, text);
  };

  const send = async () => {
    const text = draft.trim();
    if (!text || busy || sendingNow.current) return;
    sendingNow.current = true;
    setSending(true);
    try {
      await onSend(text);
      remember(draftKey, text);
      // Clear only what was sent: anything typed while the send was in flight stays.
      setDraft((current) => {
        const next = current.trim() === text ? "" : current;
        saveDraft(draftKey, next);
        return next;
      });
    } catch {
      // The chat shows the error; the draft stays.
    } finally {
      sendingNow.current = false;
      setSending(false);
      field.current?.focus();
    }
  };

  const stop = async () => {
    setStopping(true);
    // The button disables under the cursor or keyboard focus; keep focus somewhere useful.
    field.current?.focus();
    try {
      await onStop();
    } catch {
      setStopping(false); // the chat shows the error; let the user try again
    }
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (button.kind === "stop") void stop();
    else if (kind === "voice") void toggleRecording("turn");
    else void send();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // While @ suggestions show, the arrows move through them, Enter or Tab picks one, and Escape closes them.
    if (offered.length > 0 && current && !e.nativeEvent.isComposing) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const step = e.key === "ArrowDown" ? 1 : offered.length - 1;
        setPicked((Math.min(picked, offered.length - 1) + step) % offered.length);
        return;
      }
      if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
        e.preventDefault();
        pick(current.name);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setDismissed(query?.start);
        return;
      }
    }
    // Escape in an empty box stops a running reply; with nothing running, it leaves a thread.
    if (e.key === "Escape" && busy && draft === "" && !e.nativeEvent.isComposing && !stopping) {
      e.preventDefault();
      void stop();
      return;
    }
    if (e.key === "Escape" && onEscape && draft === "" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      onEscape();
      return;
    }
    if (recall(e)) return;
    const mode = { ctrlEnter: sendWithCtrlEnter, modifier: e.ctrlKey || e.metaKey };
    if (!shouldSend(e.key, e.shiftKey, e.nativeEvent.isComposing, mode)) return;
    e.preventDefault(); // no new line, whether or not this Enter sends
    void send();
  };

  /** Up on the first line or Down on the last steps through the prompts sent here; true when it did. */
  const recall = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return false;
    // Alt+arrows switch bots; the other modifiers select or move by more than a line.
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.nativeEvent.isComposing) return false;
    const direction = e.key === "ArrowUp" ? "up" : "down";
    const el = e.currentTarget;
    const state = browsingFor(draftKey);
    if (!onEdge(draft, el.selectionStart, el.selectionEnd, direction, state?.shown === draft)) return false;
    const step = browse(historyFor(draftKey), state, draft, direction);
    if (!step) return false;
    e.preventDefault();
    setBrowsing(draftKey, step.state);
    if (step.text === draft) {
      // No re-render to wait for, so no effect would place the caret (and a flag left set would move it later).
      el.setSelectionRange(draft.length, draft.length);
    } else {
      caretToEnd.current = true;
      update(step.text);
    }
    return true;
  };

  // The + menu (issue 264): where it opens, above the button.
  const [plusAt, setPlusAt] = useState<{ x: number; y: number }>();
  const openPlus = () => {
    const box = teach?.button.current?.getBoundingClientRect();
    if (!box) return;
    // Opened at the button's top, then lifted by its own height once it's drawn (below).
    setPlusAt(plusAt ? undefined : { x: box.left, y: box.top });
  };
  const plusMenuOpen = plusAt !== undefined;
  useLayoutEffect(() => {
    if (!plusMenuOpen) return;
    const top = teach?.button.current?.getBoundingClientRect().top;
    const menu = document.querySelector<HTMLElement>(".composer-plus-menu");
    if (top === undefined || !menu) return;
    const lifted = top - menu.getBoundingClientRect().height - gapOf(menu);
    setPlusAt((at) => (at && at.y !== lifted ? { ...at, y: lifted } : at));
  }, [plusMenuOpen, teach]);
  const onTeachOpen = teach?.onOpen;
  const choosePlus = useCallback(() => {
    setPlusAt(undefined);
    onTeachOpen?.();
  }, [onTeachOpen]);
  const teachButton = teach?.button;
  const closePlus = useCallback(
    (restoreFocus: boolean) => {
      setPlusAt(undefined);
      if (restoreFocus) teachButton?.current?.focus();
    },
    [teachButton],
  );

  const optionId = (id: string) => `${listId}-${id}`;
  return (
    <form className="composer" onSubmit={onSubmit}>
      {teach && (
        <button
          ref={teach.button}
          type="button"
          className="composer-plus"
          aria-label="More"
          title="More"
          aria-haspopup="menu"
          aria-expanded={plusAt !== undefined}
          onClick={openPlus}
        >
          <PlusIcon />
        </button>
      )}
      {teach && plusAt && (
        <PopupMenu
          label="More"
          items={[
            { key: "teach", label: "Teach a task", icon: <circle className="teach-record-icon" cx="8" cy="8" r="4" /> },
          ]}
          at={plusAt}
          opener={teach.button}
          className="composer-plus-menu"
          onSelect={choosePlus}
          onClose={closePlus}
        />
      )}
      {offered.length > 0 && (
        <div id={listId} className="mention-list" role="listbox" aria-label="Bots in this group chat">
          {offered.map((b) => (
            <div
              key={b.id}
              id={optionId(b.id)}
              role="option"
              tabIndex={-1}
              className="mention-option"
              aria-selected={b.id === current?.id}
              // Down, not click: the field mustn't lose focus (and its caret) first. The keys work in the field.
              onMouseDown={(e) => {
                e.preventDefault();
                pick(b.name);
              }}
            >
              @{b.name}
            </div>
          ))}
        </div>
      )}
      <textarea
        ref={field}
        aria-label={placeholder}
        placeholder={placeholder}
        value={draft}
        rows={1}
        spellCheck={spellcheck}
        // biome-ignore lint/a11y/noAutofocus: opening a chat is opening it to write in; this is the main input.
        autoFocus
        {...(mentions
          ? {
              "aria-autocomplete": "list" as const,
              "aria-expanded": offered.length > 0,
              "aria-controls": offered.length > 0 ? listId : undefined,
              "aria-activedescendant": current && offered.length > 0 ? optionId(current.id) : undefined,
            }
          : {})}
        onChange={(e) => {
          update(e.target.value);
          setCaret(e.target.selectionStart);
          setPicked(0);
        }}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
        onKeyDown={onKeyDown}
      />
      {voice && (
        <button
          type="button"
          className="composer-voice"
          aria-label={recording === "dictate" ? "Stop dictating" : "Dictate"}
          title={recording === "dictate" ? "Stop dictating" : "Dictate"}
          aria-pressed={recording === "dictate"}
          disabled={listening || recording === "turn"}
          onClick={() => void toggleRecording("dictate")}
        >
          <MicIcon />
        </button>
      )}
      {kind === "voice" ? (
        <button
          type="button"
          className="composer-action"
          data-kind="voice"
          aria-label={recording === "turn" ? "Send what you said" : "Talk to the bot"}
          title={recording === "turn" ? "Send what you said" : "Talk to the bot"}
          aria-pressed={recording === "turn"}
          disabled={listening || recording === "dictate"}
          onClick={() => void toggleRecording("turn")}
        >
          <WaveIcon />
        </button>
      ) : (
        <button
          type="submit"
          className="composer-action"
          data-kind={button.kind}
          aria-label={button.label}
          title={button.label}
          disabled={!button.enabled}
        >
          {button.kind === "stop" ? <StopIcon /> : <SendIcon />}
        </button>
      )}
    </form>
  );
}

/** The gap between the + button and its menu: the menu's --space-1-5. */
const gapOf = (el: HTMLElement) => Number.parseFloat(getComputedStyle(el).getPropertyValue("--space-1-5")) || 0;

function PlusIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 3v10M3 8h10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function SendIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M8 13V3M8 3L3.5 7.5M8 3l4.5 4.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function StopIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor" />
    </svg>
  );
}

function MicIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="5.5" y="2" width="5" height="8" rx="2.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path
        d="M3.5 7.5a4.5 4.5 0 009 0M8 12v2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

function WaveIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M2.5 7v2M5 5v6M7.5 3v10M10 5.5v5M12.5 7v2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}
