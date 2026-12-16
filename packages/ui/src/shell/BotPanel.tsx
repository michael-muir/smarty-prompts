// The right-hand bot panel: the open bot's avatar and name (editable), then its Activity (tasks, helpers, computer,
// model, routines) and its Library (issue 263).

import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { Switch } from "../settings/controls.tsx";
import "../settings/team.css";
import { modelLabel } from "../../../../server/src/model-label.ts";
import type { SandboxList } from "../../../client/src/gateway-client.ts";
import type { AvatarColor, AvatarShape, BotComputerStatus, PublicBot } from "../../../contracts/src/index.ts";
import { botColor, botShape } from "../bot-colors.ts";
import { ComputerView } from "../computer/ComputerView.tsx";
import { canOpen, cardState, gatewayIsLocal } from "../computer/computer-state.ts";
import { MoveComputerDialog } from "../computer/MoveComputerDialog.tsx";
import { labelOf } from "../computer/sandbox-choice.ts";
import { call } from "../gateway.ts";
import { BotActivity } from "../library/BotActivity.tsx";
import { BotLibrary } from "../library/BotLibrary.tsx";
import { PANEL_TABS, type PanelTab, tabForKey } from "../library/panel-state.ts";
import { platform } from "../platform.ts";
import { BotRoutines } from "../routines/BotRoutines.tsx";
import { secretsNote, shareConfirmText } from "../team/share-warning.ts";
import { TeamBotSection } from "../team/TeamBotSection.tsx";
import { personOf, useTeam } from "../team/team-state.ts";
import { useVoice } from "../voice/use-voice.ts";
import { VoiceCard } from "../voice/VoiceCard.tsx";
import { Avatar, AvatarPicker } from "./Avatar.tsx";
import { ConfirmDialog } from "./BotMenu.tsx";
import { cleanName, MAX_NAME } from "./sidebar-state.ts";

export const PANEL_ID = "bot-panel";

export function BotPanel({
  bot,
  running,
  providerLabel,
  onClose,
  onRename,
  onAvatar,
  onChangeModel,
  onShare,
  onBotChanged,
}: {
  bot: PublicBot;
  /** The bot as the gateway now has it, after it joined the team (issue 402). */
  onBotChanged?: (bot: PublicBot) => void;
  /** Shares the bot or its computer with the team, or makes it private (issue 286); rejects with the gateway's words. */
  onShare?: (what: "bot" | "computer", shared: boolean) => Promise<void>;
  /** The bot is working; its routines are read again when that ends (it may have made one in chat). */
  running: boolean;
  providerLabel: string;
  onClose(): void;
  /** Rejects when the gateway refuses; the field then goes back to the saved name. */
  onRename(name: string): Promise<void>;
  /** Saves a new shape or color; the banner says why if it fails. */
  onAvatar(avatar: { shape: AvatarShape; color: AvatarColor }): void;
  /** Opens Settings at Models & keys for this bot. */
  onChangeModel(): void;
}) {
  const close = useRef<HTMLButtonElement>(null);
  const avatarButton = useRef<HTMLButtonElement>(null);
  const [picking, setPicking] = useState(false);
  // The latest pick: each pick builds on it, not on the saved avatar, which lags while saves are on their way.
  const [picked, setPicked] = useState<{ shape: AvatarShape; color: AvatarColor }>();
  const [tab, setTab] = useState<PanelTab>("activity");
  const tabButtons = useRef<Partial<Record<PanelTab, HTMLButtonElement | null>>>({});
  // Arrows, Home and End move between the tabs and select them (the tab pattern's automatic activation).
  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const next = tabForKey(e.key, tab);
    if (!next) return;
    e.preventDefault();
    setTab(next);
    tabButtons.current[next]?.focus();
  };
  const shown = picked ?? { shape: botShape(bot.avatar.shape), color: botColor(bot.avatar.color) };

  // Another bot: its own avatar, and the picker closed so a stray click can't restyle it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the bot changes, by design.
  useEffect(() => {
    setPicking(false);
    setPicked(undefined);
    setTab("activity");
  }, [bot.id]);

  // Opening the panel moves focus into it, so keyboard users land on its first control.
  useEffect(() => {
    close.current?.focus();
  }, []);

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === "Escape" && !e.defaultPrevented) {
      e.preventDefault();
      // The picker closes first, back onto its button; the next Escape closes the panel.
      if (picking) {
        setPicking(false);
        avatarButton.current?.focus();
      } else onClose();
    }
  };

  // Where the bot's computer runs (issue 170): only when the gateway offers a choice.
  const [sandboxes, setSandboxes] = useState<SandboxList>();
  const [runsOn, setRunsOn] = useState<string>();
  const [moving, setMoving] = useState(false);
  const moveButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    let live = true;
    setRunsOn(undefined);
    Promise.all([call("sandboxes"), call("botSandbox", bot.id)]).then(
      ([list, provider]) => {
        if (!live || !list || !Array.isArray(list.providers)) return;
        setSandboxes(list);
        setRunsOn(provider);
      },
      // A gateway without a choice of sandboxes: the card stays as it was.
      () => live && setSandboxes(undefined),
    );
    return () => {
      live = false;
    };
  }, [bot.id]);
  // Voice chat (#36): shown only when this device and the gateway both have it.
  const voiceLanguages = useVoice();
  const [computer, setComputer] = useState<BotComputerStatus>();
  const [viewing, setViewing] = useState(false);
  // The live view dials the desktop on this computer, so it's offered only when the gateway is here too.
  const [localGateway, setLocalGateway] = useState(false);
  const card = useRef<HTMLButtonElement>(null);
  // Which bot the latest read is for: a reply for a bot no longer shown is dropped.
  const reading = useRef(bot.id);
  const refreshComputer = useCallback(async () => {
    const botId = bot.id;
    reading.current = botId;
    try {
      const status = await call("botComputer", botId);
      if (reading.current === botId) setComputer(status);
    } catch (err) {
      console.warn(`Couldn't read ${botId}'s computer:`, err);
      if (reading.current === botId) setComputer({ kind: "folder" }); // shown as before, with nothing to open
    }
  }, [bot.id]);
  useEffect(() => {
    setComputer(undefined);
    setViewing(false);
    void refreshComputer();
  }, [refreshComputer]);
  useEffect(() => {
    let live = true;
    platform()
      .gateway.connection()
      .then(
        (info) => live && setLocalGateway(info.ok && gatewayIsLocal(info.url)),
        (err: unknown) => console.warn("Couldn't read the gateway's address:", err),
      );
    return () => {
      live = false;
    };
  }, []);

  return (
    <aside
      id={PANEL_ID}
      className="bot-panel"
      aria-label={`About ${bot.name}`}
      data-bot-color={botColor(bot.avatar.color)}
      onKeyDown={onKeyDown}
    >
      <div className="panel-top">
        <button
          ref={close}
          type="button"
          className="icon-button"
          aria-label="Close panel"
          title="Close panel"
          onClick={onClose}
        >
          <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </button>
      </div>
      <div className="panel-identity">
        <button
          ref={avatarButton}
          type="button"
          className="avatar-button"
          aria-label="Change avatar"
          title="Change avatar"
          aria-expanded={picking}
          onClick={() => setPicking((v) => !v)}
        >
          <Avatar avatar={shown} size="large" botId={bot.id} />
        </button>
        {picking && (
          <div className="panel-picker">
            <AvatarPicker
              shape={shown.shape}
              color={shown.color}
              onChange={(avatar) => {
                setPicked(avatar);
                onAvatar(avatar);
              }}
            />
          </div>
        )}
        <NameField key={bot.id} saved={bot.name} onRename={onRename} />
      </div>

      <div className="panel-tabs" role="tablist" aria-label={`${bot.name}'s panel`}>
        {PANEL_TABS.map((t) => (
          <button
            key={t}
            ref={(el) => {
              tabButtons.current[t] = el;
            }}
            type="button"
            role="tab"
            id={`panel-tab-${t}`}
            className="panel-tab"
            aria-selected={tab === t}
            aria-controls={`panel-tabpanel-${t}`}
            tabIndex={tab === t ? 0 : -1}
            onClick={() => setTab(t)}
            onKeyDown={onTabKey}
          >
            {t === "activity" ? "Activity" : "Library"}
          </button>
        ))}
      </div>

      {tab === "library" ? (
        <div role="tabpanel" id="panel-tabpanel-library" aria-labelledby="panel-tab-library">
          <BotLibrary key={bot.id} botId={bot.id} running={running} />
        </div>
      ) : (
        <div role="tabpanel" id="panel-tabpanel-activity" aria-labelledby="panel-tab-activity">
          <BotActivity key={bot.id} botId={bot.id} running={running} />

          <PanelSection title="Computer">
            {canOpen(computer) && localGateway ? (
              // A container: the card opens its live view (issue 107).
              <button
                ref={card}
                type="button"
                className="panel-row panel-row-button"
                aria-haspopup="dialog"
                onClick={() => setViewing(true)}
              >
                <span className="row-text">
                  <span className="row-title">Bot's computer</span>
                  <span className="row-subtitle">{cardState(computer)}</span>
                </span>
                <span className="computer-thumb" aria-hidden="true">
                  <Avatar avatar={bot.avatar} size="small" botId={bot.id} />
                </span>
              </button>
            ) : (
              // A plain folder has no desktop: informational, not a button, so it doesn't promise an action.
              <div className="panel-row">
                <span className="row-text">
                  <span className="row-title">Bot's computer</span>
                  <span className="row-subtitle">{cardState(computer)}</span>
                </span>
                <span className="computer-thumb" aria-hidden="true">
                  <Avatar avatar={bot.avatar} size="small" botId={bot.id} />
                </span>
              </div>
            )}
            {sandboxes && runsOn !== undefined && (
              <div className="panel-row">
                <span className="row-text">
                  <span className="row-title">Runs on</span>
                  <span className="row-subtitle">{labelOf(sandboxes.providers, runsOn)}</span>
                </span>
                <button
                  ref={moveButton}
                  type="button"
                  className="panel-action"
                  aria-haspopup="dialog"
                  onClick={() => setMoving(true)}
                >
                  Move
                </button>
              </div>
            )}
            {moving && sandboxes && (
              <MoveComputerDialog
                botId={bot.id}
                botName={bot.name}
                current={runsOn}
                options={sandboxes.providers}
                onMoved={(provider) => {
                  setRunsOn(provider);
                  setMoving(false);
                  void refreshComputer();
                  requestAnimationFrame(() => moveButton.current?.focus());
                }}
                onClose={() => {
                  setMoving(false);
                  requestAnimationFrame(() => moveButton.current?.focus());
                }}
              />
            )}
            {viewing && computer?.kind === "container" && (
              <ComputerView
                botId={bot.id}
                botName={bot.name}
                existed={computer.state !== "absent"}
                onClose={() => {
                  setViewing(false);
                  void refreshComputer();
                  // Back to what opened it.
                  requestAnimationFrame(() => card.current?.focus());
                }}
              />
            )}
          </PanelSection>

          <PanelSection
            title="Model"
            action={
              <button type="button" className="panel-action" onClick={onChangeModel}>
                Change
              </button>
            }
          >
            <div className="panel-row">
              <span className="row-title">Provider</span>
              <span className="row-value">{providerLabel}</span>
            </div>
            <div className="panel-row">
              <span className="row-title">Model</span>
              <span className="row-value">{bot.model ? modelLabel(bot.model) : "Default"}</span>
            </div>
            <div className="panel-row">
              <span className="row-title">Roles</span>
              <span className="row-value">{bot.roles || bot.approvals ? "Its own" : "The account's"}</span>
            </div>
          </PanelSection>

          {onShare && <SharingSection bot={bot} onShare={onShare} />}
          {onShare && onBotChanged && <TeamBotSection bot={bot} onChanged={onBotChanged} Section={PanelSection} />}

          {voiceLanguages && (
            <PanelSection title="Voice chat">
              <VoiceCard bot={bot} languages={voiceLanguages} />
            </PanelSection>
          )}

          <BotRoutines key={bot.id} botId={bot.id} botName={bot.name} running={running} />
        </div>
      )}
    </aside>
  );
}

/** Who sees the bot and its computer (issue 286). Only the bot's owner can change it; others see who owns it. */
function SharingSection({
  bot,
  onShare,
}: {
  bot: PublicBot;
  onShare(what: "bot" | "computer", shared: boolean): Promise<void>;
}) {
  const team = useTeam();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [confirming, setConfirming] = useState(false);
  const botSwitch = useId();
  const computerSwitch = useId();
  const me = team?.me;
  if (!me || !bot.sharing) return null;
  const mine = bot.sharing.ownerId === me.id;
  const shared = bot.sharing.visibility === "team";
  const computerShared = bot.computerSharing?.visibility === "team";
  const owner = personOf(team, bot.sharing.ownerId ?? undefined)?.name ?? "its owner";

  const confirmText = shareConfirmText(bot.name, bot.secretCount);
  const secrets = secretsNote(bot.secretCount, shared);

  const change = async (what: "bot" | "computer", on: boolean) => {
    setBusy(true);
    try {
      await onShare(what, on);
      setError(undefined);
      setConfirming(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const closeConfirm = () => {
    setConfirming(false);
    setError(undefined);
    // Focus goes back to the switch that opened it.
    document.getElementById(botSwitch)?.focus();
  };

  return (
    <PanelSection title="Sharing">
      {confirming && confirmText && (
        <ConfirmDialog
          title={`Share ${bot.name} with the team?`}
          text={confirmText}
          confirmLabel="Share"
          busyLabel="Sharing…"
          busy={busy}
          error={error}
          onConfirm={() => void change("bot", true).then(() => document.getElementById(botSwitch)?.focus())}
          onCancel={closeConfirm}
        />
      )}
      <div className="panel-row">
        <label className="row-title" htmlFor={botSwitch}>
          Shared with the team
        </label>
        <Switch
          id={botSwitch}
          checked={shared}
          disabled={!mine || busy}
          // Sharing a bot shares the secrets it holds, so that asks first (issue 308).
          onChange={(on) => (on && confirmText ? setConfirming(true) : void change("bot", on))}
        />
      </div>
      {secrets && mine && <p className="panel-note">{secrets}</p>}
      <div className="panel-row">
        <label className="row-title" htmlFor={computerSwitch}>
          Computer shared
        </label>
        <Switch
          id={computerSwitch}
          checked={computerShared}
          disabled={!mine || busy || !shared}
          onChange={(on) => void change("computer", on)}
        />
      </div>
      <p className="panel-note" data-tone={error ? "error" : undefined} role={error ? "alert" : undefined}>
        {(confirming ? undefined : error) ??
          (mine
            ? shared
              ? "Everyone on the team can chat with it. Each person's memory and vault stay their own."
              : "Only you can see it."
            : `${owner} owns it and decides who sees it.`)}
      </p>
    </PanelSection>
  );
}

function PanelSection({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="panel-section" aria-label={title}>
      <div className="panel-heading-row">
        <h3 className="panel-heading">{title}</h3>
        {action}
      </div>
      <div className="panel-card">{children}</div>
    </section>
  );
}

/** The bot's name, edited in place: Enter or leaving the field saves, Escape puts the saved name back. */
function NameField({ saved, onRename }: { saved: string; onRename(name: string): Promise<void> }) {
  const [value, setValue] = useState(saved);
  const field: RefObject<HTMLInputElement | null> = useRef(null);
  // Set while Escape is undoing, so the blur that follows doesn't save.
  const cancelling = useRef(false);

  useEffect(() => setValue(saved), [saved]);

  const commit = async () => {
    if (cancelling.current) {
      cancelling.current = false;
      return;
    }
    const name = cleanName(value);
    if (!name || name === saved) {
      setValue(saved);
      return;
    }
    setValue(name);
    try {
      await onRename(name);
    } catch {
      // The banner says why. Put the saved name back, unless the user has typed something new since.
      setValue((current) => (current === name ? saved : current));
    }
  };

  return (
    <input
      ref={field}
      className="name-field"
      aria-label="Bot name"
      value={value}
      maxLength={MAX_NAME * 2}
      spellCheck={false}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => void commit()}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          field.current?.blur(); // blur saves
        } else if (e.key === "Escape") {
          // Undo the edit only; the panel stays open.
          e.preventDefault();
          cancelling.current = true;
          setValue(saved);
          field.current?.blur();
        }
      }}
    />
  );
}
