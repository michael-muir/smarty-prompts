// The bot sidebar: the working button, the main and pinned bots, a divider, the other bots, each bot's menu, and
// the connection status.
import { roomBots, roomLabel } from "../rooms/room-view.ts";
import "../rooms/rooms.css";
import "../settings/team.css";
import { type KeyboardEvent, type MouseEvent, useCallback, useEffect, useRef, useState } from "react";
import type { BotActivity, PublicBot, PublicRoom } from "../../../contracts/src/index.ts";
import { botColor } from "../bot-colors.ts";
import { UPDATE_ICON } from "../settings/UpdatesPage.tsx";
import { Avatar } from "./Avatar.tsx";
import { BotMenu } from "./BotMenu.tsx";
import {
  type Badge,
  badgeFor,
  type MenuAction,
  menuFor,
  sidebarLayout,
  tileLabel,
  workingButton,
} from "./sidebar-state.ts";

/** The update ring's radius in its 28-unit box, and its length. */
const RING_R = 12.5;
const RING_LENGTH = 2 * Math.PI * RING_R;

/** Menu actions that open a confirmation instead of acting at once. */
const OPENS_DIALOG: ReadonlySet<MenuAction> = new Set(["delete", "start-fresh"]);

export function Sidebar({
  bots,
  selected,
  activity,
  unread,
  connection,
  onSelect,
  onOpenSettings,
  update,
  onOpenUpdates,
  onNewBot,
  onMenuAction,
  refocus,
  onRefocus,
  rooms = [],
  selectedRoom,
  onSelectRoom,
  onNewRoom,
}: {
  bots: readonly PublicBot[];
  /** Group chats (issue 37), under the bots. */
  rooms?: readonly PublicRoom[];
  /** The open group chat, if one is open instead of a bot's chat. */
  selectedRoom?: string;
  onSelectRoom?(roomId: string): void;
  /** Opens New group chat; the button shows when given. */
  onNewRoom?(): void;
  selected: string | undefined;
  activity: readonly BotActivity[];
  unread: ReadonlySet<string>;
  connection: { state: "pending" | "ok" | "failed"; text: string };
  onSelect(botId: string): void;
  onOpenSettings(): void;
  /** The update button while one downloads (with its ring) or is ready (issues 134, 136); undefined hides it. */
  update: { label: string; percent?: number } | undefined;
  onOpenUpdates(): void;
  /** Opens Create New Bot. */
  onNewBot(): void;
  /** Resolves once the change is shown, so focus can go back to the (possibly moved) tile. */
  onMenuAction(bot: PublicBot, action: MenuAction): Promise<void>;
  /**
   * A tile to focus once the latest change is on screen (undefined: none). Held by the app, which also asks for it
   * after the delete dialog. The effect below runs after React commits: a pinned tile has moved by then (moving it
   * took its focus away), and a hidden or deleted one is gone, in which case the main bot's tile takes focus.
   */
  refocus: { botId: string } | undefined;
  onRefocus(request: { botId: string } | undefined): void;
}) {
  const running = new Set(activity.filter((a) => a.running).map((a) => a.botId));
  const working = workingButton(bots, activity, selected);
  const [showHidden, setShowHidden] = useState(false);
  const { top, rest, hiddenCount } = sidebarLayout(bots, showHidden);
  const mainId = bots[0]?.id;
  const [menu, setMenu] = useState<{ botId: string; x: number; y: number }>();
  const menuBot = menu ? bots.find((b) => b.id === menu.botId) : undefined;
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => {
    if (!refocus) return;
    const find = (id: string | undefined) =>
      id ? list.current?.querySelector<HTMLButtonElement>(`[data-bot-id="${CSS.escape(id)}"]`) : null;
    (find(refocus.botId) ?? find(mainId))?.focus();
    onRefocus(undefined);
  }, [refocus, mainId, onRefocus]);
  const focusTile = useCallback((botId: string) => onRefocus({ botId }), [onRefocus]);

  // Nothing left to show: back to normal, so a bot hidden later disappears as the user expects.
  useEffect(() => {
    if (hiddenCount === 0) setShowHidden(false);
  }, [hiddenCount]);

  const openBotId = menu?.botId;
  const closeMenu = useCallback(
    (restoreFocus: boolean) => {
      setMenu(undefined);
      if (restoreFocus && openBotId) focusTile(openBotId);
    },
    [focusTile, openBotId],
  );

  /** Opens beside the tile, overlapping it, as in the reference. */
  const openMenu = (botId: string, tileEl: HTMLElement) => {
    const r = tileEl.getBoundingClientRect();
    setMenu({ botId, x: r.left + r.width * 0.4, y: r.top + r.height * 0.28 });
  };

  const tile = (bot: PublicBot) => {
    const badge = badgeFor({ running: running.has(bot.id), unread: unread.has(bot.id), main: bot.id === mainId });
    return (
      <li key={bot.id}>
        <BotTile
          bot={bot}
          badge={badge}
          current={!selectedRoom && bot.id === selected}
          menuOpen={menu?.botId === bot.id}
          onSelect={onSelect}
          onMenu={openMenu}
        />
      </li>
    );
  };

  return (
    <nav id="app-drawer" className="sidebar" aria-label="Bots">
      <div className="sidebar-top">
        {working && (
          <button
            type="button"
            className="working-button"
            aria-label={working.label}
            title={working.label}
            onClick={() => onSelect(working.target)}
          >
            <span className="working-spinner" aria-hidden="true" />
          </button>
        )}
      </div>
      {/* One list for arrow-key movement; the divider is decoration between the main bot and the rest. */}
      <ul ref={list} className="bot-list" onKeyDown={moveFocus}>
        {top.map(tile)}
        {rest.length > 0 && <li className="bot-divider" aria-hidden="true" />}
        {rest.map(tile)}
        {rooms.length > 0 && <li className="bot-divider" aria-hidden="true" />}
        {rooms.map((room) => (
          <li key={room.id}>
            <button
              type="button"
              className="bot-tile room-tile"
              data-room-id={room.id}
              aria-current={room.id === selectedRoom ? "page" : undefined}
              aria-label={roomLabel(room, bots)}
              title={room.name}
              onClick={() => onSelectRoom?.(room.id)}
            >
              <span className="room-faces" aria-hidden="true">
                {roomBots(room, bots)
                  .slice(0, 2)
                  .map((b) => (
                    <Avatar key={b.id} avatar={b.avatar} size="small" botId={b.id} />
                  ))}
              </span>
              {room.working && <span className="tile-badge" data-badge="running" aria-hidden="true" />}
            </button>
          </li>
        ))}
      </ul>
      {menu && menuBot && (
        <BotMenu
          label={menuBot.name}
          items={menuFor(menuBot, menuBot.id === mainId)}
          at={menu}
          onClose={closeMenu}
          onAction={(action) => {
            setMenu(undefined);
            // Delete and Start fresh open a dialog, which takes focus and gives it back itself.
            void onMenuAction(menuBot, action).then(() => {
              if (!OPENS_DIALOG.has(action)) focusTile(menuBot.id);
            });
          }}
        />
      )}
      <div className="sidebar-bottom">
        {update && (
          <button
            type="button"
            className="sidebar-icon-button update-button"
            aria-label={update.label}
            title={update.label}
            onClick={onOpenUpdates}
          >
            {update.percent !== undefined && (
              <svg className="update-ring" viewBox="0 0 28 28" aria-hidden="true">
                <circle className="update-ring-track" cx="14" cy="14" r={RING_R} fill="none" strokeWidth="2" />
                <circle
                  className="update-ring-fill"
                  cx="14"
                  cy="14"
                  r={RING_R}
                  fill="none"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeDasharray={RING_LENGTH}
                  strokeDashoffset={RING_LENGTH * (1 - update.percent / 100)}
                />
              </svg>
            )}
            <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
              {UPDATE_ICON}
            </svg>
          </button>
        )}
        <button type="button" className="sidebar-icon-button" aria-label="New bot" title="New bot" onClick={onNewBot}>
          <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M8 3v10M3 8h10" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          </svg>
        </button>
        {onNewRoom && bots.length >= 2 && (
          <button
            type="button"
            className="sidebar-icon-button"
            aria-label="New group chat"
            title="New group chat"
            onClick={onNewRoom}
          >
            <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
              <path
                d="M6 7.5a2 2 0 100-4 2 2 0 000 4zM2 13c.4-2 2-3 4-3s3.6 1 4 3M11 4.5a1.7 1.7 0 110 3.4M12 10c1.2.3 2 1.3 2.2 2.6"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.3"
                strokeLinecap="round"
              />
            </svg>
          </button>
        )}
        {hiddenCount > 0 && (
          <button
            type="button"
            className="sidebar-icon-button"
            aria-pressed={showHidden}
            aria-label={showHidden ? "Leave hidden bots out" : `Show hidden bots (${hiddenCount})`}
            title={showHidden ? "Leave hidden bots out" : `Show hidden bots (${hiddenCount})`}
            onClick={() => setShowHidden((v) => !v)}
          >
            <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
              <path
                d={
                  showHidden
                    ? "M2 8s2.2-4 6-4 6 4 6 4-2.2 4-6 4-6-4-6-4zM8 6.5a1.5 1.5 0 100 3 1.5 1.5 0 000-3z"
                    : "M2 8s2.2-4 6-4 6 4 6 4-2.2 4-6 4-6-4-6-4zM8 6.5a1.5 1.5 0 100 3 1.5 1.5 0 000-3zM2.5 2.5l11 11"
                }
                fill="none"
                stroke="currentColor"
                strokeWidth="1.2"
                strokeLinecap="round"
              />
            </svg>
          </button>
        )}
        <button
          type="button"
          className="sidebar-icon-button"
          aria-label="Settings"
          title="Settings"
          onClick={onOpenSettings}
        >
          <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
            <path
              d="M8 5.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5zM8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.3"
              strokeLinecap="round"
            />
          </svg>
        </button>
        {/* A live region announces its text content, so the words are in it (hidden), not in aria-label. */}
        <span className="connection-dot" role="status" title={connection.text} data-state={connection.state}>
          <span className="visually-hidden">{connection.text}</span>
        </span>
      </div>
    </nav>
  );
}

function BotTile({
  bot,
  badge,
  current,
  menuOpen,
  onSelect,
  onMenu,
}: {
  bot: PublicBot;
  badge: Badge;
  current: boolean;
  menuOpen: boolean;
  onSelect(botId: string): void;
  onMenu(botId: string, tile: HTMLElement): void;
}) {
  const shared = bot.sharing?.visibility === "team";
  return (
    <button
      type="button"
      className="bot-tile"
      data-bot-id={bot.id}
      data-hidden={bot.hidden || undefined}
      aria-current={current ? "page" : undefined}
      aria-label={`${tileLabel(bot.name, badge)}${shared ? ", shared with the team" : ""}`}
      aria-haspopup="menu"
      aria-expanded={menuOpen}
      title={shared ? `${bot.name} (shared)` : bot.name}
      data-bot-color={botColor(bot.avatar.color)}
      onClick={() => onSelect(bot.id)}
      onContextMenu={(e: MouseEvent<HTMLButtonElement>) => {
        e.preventDefault();
        onMenu(bot.id, e.currentTarget);
      }}
      onKeyDown={(e) => {
        // The keyboard's own ways to open a context menu.
        if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
          e.preventDefault();
          onMenu(bot.id, e.currentTarget);
        }
      }}
    >
      <Avatar avatar={bot.avatar} botId={bot.id} />
      {badge && <span className="tile-badge" data-badge={badge} aria-hidden="true" />}
      {shared && (
        // Shared with the team (issue 286): a small two-people mark at the tile's lower corner.
        <span className="tile-shared" aria-hidden="true">
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path
              d="M6 7.5a2.25 2.25 0 100-4.5 2.25 2.25 0 000 4.5zM2 13c0-2.2 1.8-3.8 4-3.8s4 1.6 4 3.8M11 7.2a1.9 1.9 0 100-3.8M11.5 9.3c1.5.3 2.5 1.6 2.5 3.2"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
      )}
    </button>
  );
}

/** Up/Down move between bot tiles, Home/End jump to the ends. */
function moveFocus(e: KeyboardEvent<HTMLUListElement>) {
  const keys = ["ArrowUp", "ArrowDown", "Home", "End"];
  if (!keys.includes(e.key)) return;
  const tiles = [...e.currentTarget.querySelectorAll<HTMLButtonElement>(".bot-tile")];
  const at = tiles.indexOf(document.activeElement as HTMLButtonElement);
  if (at < 0) return;
  e.preventDefault();
  const next =
    e.key === "Home"
      ? 0
      : e.key === "End"
        ? tiles.length - 1
        : Math.min(tiles.length - 1, Math.max(0, at + (e.key === "ArrowDown" ? 1 : -1)));
  tiles[next]?.focus();
}
