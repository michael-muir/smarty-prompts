// Settings › Bridges (issue 326): the Slack, Telegram, Discord and Teams bridges, each with its status, Check, Remove
// and details (who may talk to it, which chats go to which bot, picked from recent chats, issue 344), and Add bridge.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { PublicBot, PublicBridge } from "../../../contracts/src/index.ts";
import { BridgeDialog } from "../bridges/BridgeDialog.tsx";
import {
  ANY_CHAT,
  bridgeLine,
  ENCRYPTED_CHAT,
  emailLinks,
  emailLinkText,
  GUIDE_NOTE,
  ignoredLine,
  linkText,
  parseUserIds,
  recentChatLine,
  recentChatName,
  showsBridgeShare,
  statusTone,
  USER_ID_HINT,
  VERIFY_TOKEN,
  visibleLinks,
  WEBHOOK_HINT,
  WEBHOOK_HINT_DEFAULT,
} from "../bridges/bridge-view.ts";
import "../bridges/bridges.css";
import "../connectors/connectors.css";
import { call } from "../gateway.ts";
import { ConfirmDialog } from "../shell/BotMenu.tsx";
import { useTeam } from "../team/team-state.ts";
import { Select, Switch } from "./controls.tsx";

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** A speech bubble with an arrow: a chat carried over from another app. */
const BRIDGE_ICON = <path d="M2.5 3.5h8v6h-4l-2.5 2v-2h-1.5zM12.5 6.5h1v5h-1v1.5l-2-1.5h-3" />;

export function BridgesPage({
  bots,
  now = Date.now,
  onShare,
}: {
  bots: readonly PublicBot[];
  now?: () => number;
  /** Shares a bridge with the team, or stops (issue 339). Without it the switch stays hidden. Resolves with the bridge. */
  onShare?(id: string, shared: boolean): Promise<PublicBridge>;
}) {
  const [bridges, setBridges] = useState<PublicBridge[]>();
  const [error, setError] = useState<string>();
  const [status, setStatus] = useState<{ id: string; text: string; tone?: "error" }>();
  const [checking, setChecking] = useState<string>();
  const [open, setOpen] = useState<string>();
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<PublicBridge>();
  const [removeBusy, setRemoveBusy] = useState(false);
  const [removeError, setRemoveError] = useState<string>();
  const addButton = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const team = useTeam();

  const reload = useCallback(async () => {
    try {
      setBridges(await call("listBridges"));
      setError(undefined);
    } catch (err) {
      setError(`Couldn't read your bridges: ${message(err)}`);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  /** Shares or stops, then reads the list again so every row shows what the gateway now has. */
  const share = async (id: string, shared: boolean): Promise<PublicBridge> => {
    if (!onShare) throw new Error("Sharing isn't available here.");
    const b = await onShare(id, shared);
    void reload();
    return b;
  };

  /** Puts a changed bridge in the list, as the gateway answered. */
  const replace = (b: PublicBridge) => setBridges((list) => list?.map((x) => (x.id === b.id ? b : x)));

  const check = async (b: PublicBridge) => {
    setChecking(b.id);
    setStatus(undefined);
    try {
      const fresh = await call("checkBridge", b.id);
      replace(fresh);
      setStatus({ id: b.id, text: `${b.name} accepted its tokens and is connecting again.` });
    } catch (err) {
      setStatus({ id: b.id, text: message(err), tone: "error" });
    } finally {
      setChecking(undefined);
    }
  };

  const confirmRemove = async () => {
    if (!removing) return;
    setRemoveBusy(true);
    setRemoveError(undefined);
    try {
      await call("removeBridge", removing.id);
      setRemoving(undefined);
      await reload();
      requestAnimationFrame(() => addButton.current?.focus());
    } catch (err) {
      setRemoveError(message(err));
    } finally {
      setRemoveBusy(false);
    }
  };

  if (!bridges) {
    return (
      <p className="settings-note" data-tone={error ? "error" : undefined}>
        {error ?? "Loading…"}
      </p>
    );
  }
  return (
    <>
      <p className="settings-note connectors-intro">
        Talk to your bots from Slack, Telegram, Discord, Microsoft Teams, WhatsApp, Matrix or Signal, or give one an
        email address. Only the people you allow can reach them, and each chat goes to the bot you link it to.{" "}
        {GUIDE_NOTE}
      </p>
      {error && (
        <p className="settings-note connectors-intro" data-tone="error" role="alert">
          {error}
        </p>
      )}
      <div className="bridge-bar">
        <button
          ref={addButton}
          type="button"
          className="button primary small"
          onClick={(e) => {
            opener.current = e.currentTarget;
            setAdding(true);
          }}
        >
          Add bridge
        </button>
      </div>
      <div className="settings-card">
        {bridges.length === 0 ? (
          <p className="connector-empty">No bridges yet. Add one to talk to your bots from another app.</p>
        ) : (
          <ul className="connector-list">
            {bridges.map((b) => {
              const tone = statusTone(b);
              const detailsId = `bridge-details-${b.id}`;
              return (
                <li key={b.id} className="connector-row bridge-row">
                  <svg
                    className="icon bridge-app"
                    viewBox="0 0 16 16"
                    aria-hidden="true"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    {BRIDGE_ICON}
                  </svg>
                  <span className="connector-text">
                    <span className="settings-label">{b.name}</span>
                    <span className="settings-description bridge-line" data-tone={tone} title={bridgeLine(b, now())}>
                      <span className="bridge-dot" data-tone={tone} aria-hidden="true" />
                      {bridgeLine(b, now())}
                    </span>
                    {b.status.notice && (
                      <span className="settings-description bridge-notice" data-tone="attention">
                        {b.status.notice}
                      </span>
                    )}
                    {status?.id === b.id && (
                      <span
                        className="settings-description bridge-status"
                        role={status.tone ? "alert" : "status"}
                        data-tone={status.tone}
                      >
                        {status.text}
                      </span>
                    )}
                  </span>
                  <span className="bridge-actions">
                    <button
                      type="button"
                      className="button secondary small"
                      aria-expanded={open === b.id}
                      aria-controls={open === b.id ? detailsId : undefined}
                      aria-label={`Manage ${b.name}`}
                      onClick={() => {
                        // Fresh on open: chats people wrote in since the page loaded show up to link.
                        if (open !== b.id) void reload();
                        setOpen(open === b.id ? undefined : b.id);
                      }}
                    >
                      Manage
                    </button>
                    <button
                      type="button"
                      className="button secondary small"
                      disabled={checking === b.id}
                      aria-label={`Check ${b.name}`}
                      onClick={() => void check(b)}
                    >
                      {checking === b.id ? "Checking…" : "Check"}
                    </button>
                    <button
                      type="button"
                      className="button secondary small"
                      aria-label={`Remove ${b.name}`}
                      onClick={(e) => {
                        opener.current = e.currentTarget;
                        setRemoveError(undefined);
                        setRemoving(b);
                      }}
                    >
                      Remove
                    </button>
                  </span>
                  {open === b.id && (
                    <BridgeDetails
                      id={detailsId}
                      bridge={b}
                      bots={bots}
                      now={now}
                      onChanged={replace}
                      onShare={onShare && showsBridgeShare(b, team) ? share : undefined}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {adding && (
        <BridgeDialog
          onAdd={async (input) => {
            const added = await call("addBridge", input);
            setAdding(false);
            await reload();
            setOpen(added.id);
            requestAnimationFrame(() => addButton.current?.focus());
          }}
          onClose={() => {
            setAdding(false);
            requestAnimationFrame(() => opener.current?.focus());
          }}
        />
      )}
      {removing && (
        <ConfirmDialog
          title={`Remove ${removing.name}?`}
          text="Its chats stop reaching your bots, and its tokens are deleted. The bot in the other app stays until you remove it there."
          confirmLabel="Remove"
          busyLabel="Removing…"
          danger
          busy={removeBusy}
          error={removeError}
          onConfirm={() => void confirmRemove()}
          onCancel={() => {
            setRemoving(undefined);
            requestAnimationFrame(() => opener.current?.focus());
          }}
        />
      )}
    </>
  );
}

/** Under a bridge's row: who may talk to it, its chats' links, and (on a team) the share switch. */
function BridgeDetails({
  id,
  bridge,
  bots,
  now,
  onChanged,
  onShare,
}: {
  id: string;
  bridge: PublicBridge;
  bots: readonly PublicBot[];
  now(): number;
  onChanged(b: PublicBridge): void;
  onShare?(id: string, shared: boolean): Promise<PublicBridge>;
}) {
  const uid = useId();
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [person, setPerson] = useState("");
  const [chatId, setChatId] = useState("");
  const [chatName, setChatName] = useState("");
  const [botId, setBotId] = useState(bots[0]?.id ?? "");
  const [copied, setCopied] = useState<string>();
  const personInput = useRef<HTMLInputElement>(null);
  const botName = (botId: string) => bots.find((b) => b.id === botId)?.name ?? "a bot you can't see";

  const run = async (work: () => Promise<PublicBridge>): Promise<boolean> => {
    setBusy(true);
    setProblem(undefined);
    try {
      onChanged(await work());
      return true;
    } catch (err) {
      setProblem(message(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const saveAllow = (allow: string[]) => run(() => call("updateBridge", bridge.id, { allow }));

  const addPeople = async () => {
    const more = parseUserIds(person).filter((p) => !bridge.allow.includes(p));
    if (more.length === 0) return;
    if (await saveAllow([...bridge.allow, ...more])) {
      setPerson("");
      personInput.current?.focus();
    }
  };

  const linkChat = (chat: string, name: string) =>
    run(() => call("linkBridgeChat", bridge.id, chat, { botId, ...(name !== "" ? { chatName: name } : {}) }));

  const link = async () => {
    const chat = chatId.trim();
    if (chat === "" || botId === "") {
      setProblem(chat === "" ? "Type the chat's ID." : "Pick a bot.");
      return;
    }
    if (await linkChat(chat, chatName.trim())) {
      setChatId("");
      setChatName("");
    }
  };

  const recent = bridge.recentChats ?? [];

  const copy = async (what: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
    } catch (err) {
      setProblem(`Couldn't copy: ${message(err)}`);
    }
  };
  const verifyToken = bridge.config?.[VERIFY_TOKEN];
  const isEmail = bridge.kind === "email";

  return (
    <div id={id} className="bridge-details">
      {bridge.webhookUrl && (
        // Apps that post to the gateway (issue 351): the address to paste into the app's settings.
        <fieldset className="bridge-section">
          <legend className="bridge-section-title">Webhook</legend>
          <div className="bridge-inline">
            <input
              className="connector-input connector-mono"
              value={bridge.webhookUrl}
              readOnly
              aria-label="Webhook URL"
              spellCheck={false}
            />
            <button
              type="button"
              className="button secondary small"
              aria-label="Copy the webhook URL"
              onClick={() => void copy("url", bridge.webhookUrl ?? "")}
            >
              {copied === "url" ? "Copied" : "Copy"}
            </button>
          </div>
          {verifyToken && (
            <div className="bridge-inline">
              <input
                className="connector-input connector-mono"
                value={verifyToken}
                readOnly
                aria-label="Verify token"
                spellCheck={false}
              />
              <button
                type="button"
                className="button secondary small"
                aria-label="Copy the verify token"
                onClick={() => void copy("token", verifyToken)}
              >
                {copied === "token" ? "Copied" : "Copy"}
              </button>
            </div>
          )}
          <span className="connector-hint">{WEBHOOK_HINT[bridge.kind] ?? WEBHOOK_HINT_DEFAULT}</span>
        </fieldset>
      )}

      <fieldset className="bridge-section">
        <legend className="bridge-section-title">Who can talk to it</legend>
        {bridge.allow.length === 0 ? (
          <p className="bridge-empty">Nobody yet: the bridge ignores everyone.</p>
        ) : (
          <ul className="bridge-chips">
            {bridge.allow.map((p) => (
              <li key={p} className="bridge-chip">
                {p}
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Remove ${p}`}
                  title="Remove"
                  disabled={busy}
                  onClick={() => void saveAllow(bridge.allow.filter((x) => x !== p))}
                >
                  <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
                    <path d="M5 5l6 6M11 5l-6 6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                  </svg>
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="bridge-inline">
          <input
            ref={personInput}
            className="connector-input connector-mono"
            value={person}
            placeholder={isEmail ? "Address or @domain" : "User ID"}
            aria-label={isEmail ? "Address or domain to allow" : "User ID to allow"}
            aria-describedby={`${uid}-who`}
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => setPerson(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void addPeople();
              }
            }}
          />
          <button
            type="button"
            className="button secondary small"
            disabled={busy || person.trim() === ""}
            onClick={() => void addPeople()}
          >
            Allow
          </button>
        </div>
        <span id={`${uid}-who`} className="connector-hint">
          {USER_ID_HINT[bridge.kind]}
        </span>
      </fieldset>

      {isEmail ? (
        <EmailSections
          bridge={bridge}
          bots={bots}
          botId={botId}
          setBotId={setBotId}
          busy={busy}
          now={now}
          botName={botName}
          copied={copied}
          onCopy={(text) => void copy("address", text)}
          onRun={run}
        />
      ) : (
        <fieldset className="bridge-section">
          <legend className="bridge-section-title">Chats</legend>
          {visibleLinks(bridge).length === 0 ? (
            <p className="bridge-empty">No chats linked. A chat that isn't linked gets a short reply saying so.</p>
          ) : (
            <ul className="bridge-links">
              {visibleLinks(bridge).map((l) => (
                <li key={l.chatId} className="bridge-link">
                  <span className="bridge-link-text">{linkText(l, botName)}</span>
                  <button
                    type="button"
                    className="button secondary small"
                    aria-label={`Unlink ${l.chatName ?? l.chatId}`}
                    disabled={busy}
                    onClick={() => void run(() => call("unlinkBridgeChat", bridge.id, l.chatId))}
                  >
                    Unlink
                  </button>
                </li>
              ))}
            </ul>
          )}
          {bots.length > 0 && (
            <div className="bridge-inline">
              <label className="bridge-subtitle" htmlFor={`${uid}-bot`}>
                Link chats to
              </label>
              <Select
                id={`${uid}-bot`}
                value={botId}
                options={bots.map((b) => ({ value: b.id, label: b.name }))}
                onChange={setBotId}
              />
            </div>
          )}
          {recent.length > 0 && (
            <>
              <span className="bridge-subtitle" id={`${uid}-recent`}>
                Recent chats
              </span>
              <ul className="bridge-links bridge-recent" aria-labelledby={`${uid}-recent`}>
                {recent.map((c) => (
                  <li key={c.chatId} className="bridge-link">
                    <span className="bridge-recent-text">
                      <span className="bridge-link-text">{recentChatName(c)}</span>
                      <span className="bridge-recent-meta">
                        <span className="connector-mono">{c.chatId}</span> · {recentChatLine(c, now())}
                      </span>
                    </span>
                    {c.encrypted ? (
                      // The bridge can't read end-to-end encrypted chats (issue 353), so there's nothing to link.
                      <span className="bridge-unsupported">{ENCRYPTED_CHAT}</span>
                    ) : (
                      <button
                        type="button"
                        className="button secondary small"
                        aria-label={`Link ${recentChatName(c)}`}
                        disabled={busy || botId === ""}
                        onClick={() => void linkChat(c.chatId, c.chatName ?? "")}
                      >
                        Link
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
          <span className="bridge-subtitle">{recent.length > 0 ? "Or type a chat ID" : "Link a chat by its ID"}</span>
          <div className="bridge-inline">
            <input
              className="connector-input connector-mono"
              value={chatId}
              placeholder="Chat ID"
              aria-label="Chat ID"
              spellCheck={false}
              autoComplete="off"
              onChange={(e) => setChatId(e.target.value)}
            />
            <input
              className="connector-input"
              value={chatName}
              placeholder="Name (optional)"
              aria-label="Chat name"
              autoComplete="off"
              onChange={(e) => setChatName(e.target.value)}
            />
            <button type="button" className="button secondary small" disabled={busy} onClick={() => void link()}>
              Link
            </button>
          </div>
          <span className="connector-hint">
            {recent.length > 0
              ? "Chats show up here when an allowed person writes in one that isn't linked. "
              : "Write to the bot from the chat and it shows up here to pick. "}
            Linking a chat that's already linked moves it to the bot you pick.
          </span>
        </fieldset>
      )}

      {onShare && (
        <div className="integration-share">
          <label className="integration-share-label" htmlFor={`${uid}-share`}>
            Share with the team
            <span className="integration-share-note">
              {bridge.visibility === "team"
                ? "Team members can link chats and be on its allow list."
                : "Only you can change it."}
            </span>
          </label>
          <Switch
            id={`${uid}-share`}
            checked={bridge.visibility === "team"}
            disabled={busy}
            onChange={(on) => void run(() => onShare(bridge.id, on))}
          />
        </div>
      )}

      {problem && (
        <p className="confirm-error" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}

/**
 * An email bridge's details (issue 387): its address to copy, the step that links it to a bot (the `*` link; each
 * email thread's own link is only counted), and the mail it ignored.
 */
function EmailSections({
  bridge,
  bots,
  botId,
  setBotId,
  busy,
  now,
  botName,
  copied,
  onCopy,
  onRun,
}: {
  bridge: PublicBridge;
  bots: readonly PublicBot[];
  botId: string;
  setBotId(id: string): void;
  busy: boolean;
  now(): number;
  botName(id: string): string;
  copied: string | undefined;
  onCopy(text: string): void;
  onRun(work: () => Promise<PublicBridge>): Promise<boolean>;
}) {
  const uid = useId();
  const { any } = emailLinks(bridge);
  const ignored = bridge.status.ignored ?? [];
  return (
    <>
      {bridge.account && (
        <fieldset className="bridge-section">
          <legend className="bridge-section-title">Address</legend>
          <div className="bridge-inline">
            <input
              className="connector-input connector-mono"
              value={bridge.account}
              readOnly
              aria-label="The bot's email address"
              spellCheck={false}
            />
            <button
              type="button"
              className="button secondary small"
              aria-label="Copy the address"
              onClick={() => onCopy(bridge.account ?? "")}
            >
              {copied === "address" ? "Copied" : "Copy"}
            </button>
          </div>
          <span className="connector-hint">
            Give this to the people on the list. Each email thread becomes a thread in the bot's chat.
          </span>
        </fieldset>
      )}

      <fieldset className="bridge-section">
        <legend className="bridge-section-title">Bot</legend>
        {any ? (
          <ul className="bridge-links">
            <li className="bridge-link">
              <span className="bridge-link-text">{emailLinkText(bridge, botName)}</span>
              <button
                type="button"
                className="button secondary small"
                aria-label="Unlink this address"
                disabled={busy}
                onClick={() => void onRun(() => call("unlinkBridgeChat", bridge.id, ANY_CHAT))}
              >
                Unlink
              </button>
            </li>
          </ul>
        ) : (
          <p className="bridge-empty bridge-step" data-tone="attention">
            Link this address to a bot: until then, its email reaches no bot.
          </p>
        )}
        {bots.length > 0 ? (
          <div className="bridge-inline">
            <label className="bridge-subtitle" htmlFor={`${uid}-bot`}>
              {any ? "Move to" : "Link to"}
            </label>
            <Select
              id={`${uid}-bot`}
              value={botId}
              options={bots.map((b) => ({ value: b.id, label: b.name }))}
              onChange={setBotId}
            />
            <button
              type="button"
              className={any ? "button secondary small" : "button primary small"}
              disabled={busy || botId === "" || any?.botId === botId}
              onClick={() => void onRun(() => call("linkBridgeChat", bridge.id, ANY_CHAT, { botId }))}
            >
              {any ? "Move" : "Link"}
            </button>
          </div>
        ) : (
          <p className="bridge-empty">Create a bot first, then link this address to it.</p>
        )}
      </fieldset>

      <fieldset className="bridge-section">
        <legend className="bridge-section-title">Ignored email</legend>
        {ignored.length === 0 ? (
          <p className="bridge-empty">Nothing ignored since the gateway started.</p>
        ) : (
          <ul className="bridge-links bridge-recent">
            {ignored.map((m) => (
              <li key={`${m.at}-${m.from}-${m.subject}`} className="bridge-link">
                <span className="bridge-recent-text">
                  <span className="bridge-link-text">
                    <span className="connector-mono">{m.from}</span> · {m.subject || "(no subject)"}
                  </span>
                  <span className="bridge-recent-meta">{ignoredLine(m, now())}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
        <span className="connector-hint">
          Ignored mail stays unread in the mailbox. To let someone in, add their address or @domain above.
        </span>
      </fieldset>
    </>
  );
}
