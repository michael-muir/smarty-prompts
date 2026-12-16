// The app's main screen: the bot sidebar, the open bot's chat, and the bot panel. App owns what's shared between
// them (the bots, the selection, every bot's activity, new replies, the panel); Chat owns one conversation.

import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { StreamState } from "../../client/src/subscribe.ts";
import { TranscriptView } from "../../client/src/transcript-view.ts";
import type { ConnectionInfo } from "../../contracts/src/gateway-calls.ts";
import type {
  AvatarColor,
  AvatarShape,
  BotActivity,
  CardAnswerIn,
  LocalCardInput,
  ProviderSummary,
  PublicBot,
  PublicRoom,
  TeachInfo,
  TranscriptEntry,
} from "../../contracts/src/index.ts";
import { type AppSettings, DEFAULT_SETTINGS } from "../../contracts/src/settings.ts";
import { restartWarning, sidebarUpdate, type UpdateStatus, updatePill } from "../../contracts/src/updates.ts";
import { botColor } from "./bot-colors.ts";
import { useBridgedApps } from "./bridges/use-bridged.ts";
import { RENDERED_CARD_KINDS } from "./chat/Card.tsx";
import type { RowContext } from "./chat/ChatRow.tsx";
import { Composer } from "./chat/Composer.tsx";
import { conversation, isConfirmed, type PendingMessage, replyCounts, waitingThreads } from "./chat/rows.ts";
import { Transcript } from "./chat/Transcript.tsx";
import { call } from "./gateway.ts";
import { Onboarding } from "./onboarding/Onboarding.tsx";
import { platform } from "./platform.ts";
import { RoomChat } from "./rooms/RoomChat.tsx";
import { RoomDialog } from "./rooms/RoomDialog.tsx";
import { BridgesPage } from "./settings/BridgesPage.tsx";
import { ComputerPage } from "./settings/ComputerPage.tsx";
import { ConnectorsPage } from "./settings/ConnectorsPage.tsx";
import { GeneralPage } from "./settings/GeneralPage.tsx";
import { MailboxesPage } from "./settings/MailboxesPage.tsx";
import { MemoryPage } from "./settings/MemoryPage.tsx";
import { ModelsPage } from "./settings/ModelsPage.tsx";
import { PermissionsPage } from "./settings/PermissionsPage.tsx";
import { RoutinesPage } from "./settings/RoutinesPage.tsx";
import { SettingsDialog, type SettingsPage } from "./settings/SettingsDialog.tsx";
import { SkillsPage, useKnowledge } from "./settings/SkillsPage.tsx";
import { TeamPage } from "./settings/TeamPage.tsx";
import { UpdatesPage } from "./settings/UpdatesPage.tsx";
import { UsagePage } from "./settings/UsagePage.tsx";
import { VaultPage } from "./settings/VaultPage.tsx";
import { VoicePage } from "./settings/VoicePage.tsx";
import { Avatar } from "./shell/Avatar.tsx";
import { ConfirmDialog, DeleteBotDialog } from "./shell/BotMenu.tsx";
import { BotPanel, PANEL_ID } from "./shell/BotPanel.tsx";
import { CreateBotDialog } from "./shell/CreateBotDialog.tsx";
import { noteActivity } from "./shell/face-director.ts";
import { PhoneMenuButton } from "./shell/PhoneMenuButton.tsx";
import { type PaletteChoice, SearchPalette } from "./shell/SearchPalette.tsx";
import { ShortcutsDialog } from "./shell/ShortcutsDialog.tsx";
import { Sidebar } from "./shell/Sidebar.tsx";
import { matchShortcut } from "./shell/shortcuts.ts";
import { afterDelete, freeColor, type MenuAction, nextUnread, sidebarLayout } from "./shell/sidebar-state.ts";
import { UpdatePill } from "./shell/UpdatePill.tsx";
import { TeachDialog } from "./teach/TeachDialog.tsx";
import { teachInfo, useTeachAvailable } from "./teach/use-teach.ts";
import { failText } from "./team/proposal-view.ts";
import { useTeam } from "./team/team-state.ts";
import { useLayout } from "./theme/breakpoints.ts";
import { useSpokenReply } from "./voice/use-spoken-reply.ts";
import { useVoice } from "./voice/use-voice.ts";
import "./shell/shell.css";

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
const colorOf = (bot: PublicBot) => botColor(bot.avatar.color);

export function App() {
  const [connection, setConnection] = useState<ConnectionInfo>();
  const [version, setVersion] = useState<string | null>();
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus>({ state: "idle" });
  /** The update pills the user hid this session (issue 136), by step and version. */
  const [hiddenPills, setHiddenPills] = useState<ReadonlySet<string>>(() => new Set());
  /** Restart's confirmation while bots are working: its text, and a failure to start the install. */
  const [restarting, setRestarting] = useState<{ text: string; busy: boolean; error?: string }>();
  const [bots, setBots] = useState<PublicBot[]>([]);
  const [providers, setProviders] = useState<ProviderSummary[]>([]);
  const [selected, setSelected] = useState<string>();
  const [activity, setActivity] = useState<BotActivity[]>([]);
  const [unread, setUnread] = useState<ReadonlySet<string>>(() => new Set());
  const [panelOpen, setPanelOpen] = useState(false);
  // Phones (issue 174): the rail is a drawer, opened from the chat header's menu button.
  const layout = useLayout();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const toggleDrawer = useCallback(() => setDrawerOpen((open) => !open), []);
  useEffect(() => {
    if (layout !== "phone") setDrawerOpen(false);
  }, [layout]);
  useEffect(() => {
    if (!drawerOpen) return;
    document.querySelector<HTMLElement>(".sidebar button")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      setDrawerOpen(false);
      document.querySelector<HTMLButtonElement>(".phone-menu-button")?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawerOpen]);
  const [error, setError] = useState<string>();
  const [renameError, setRenameError] = useState<string>();
  /** A bot-menu action that failed (pin, hide, copy). */
  const [botError, setBotError] = useState<string>();
  /** The bot being deleted, while its confirmation is open. */
  const [deleting, setDeleting] = useState<{ bot: PublicBot; busy: boolean; error?: string }>();
  /** The bot starting fresh, while its confirmation is open. */
  const [freshening, setFreshening] = useState<{ bot: PublicBot; busy: boolean; error?: string }>();
  /** Create New Bot is open. */
  const [creating, setCreating] = useState(false);
  // Group chats (issue 37): every room, the one open (instead of a bot's chat), and New group chat.
  const [rooms, setRooms] = useState<PublicRoom[]>([]);
  const [openRoom, setOpenRoom] = useState<string>();
  const [creatingRoom, setCreatingRoom] = useState(false);
  /** The search palette and the shortcuts sheet (#23). */
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  /** A message to scroll to and highlight, from the palette; `n` makes the same message count again. */
  const [jump, setJump] = useState<{ botId: string; entryId: string; threadId?: string; n: number }>();
  /** A sidebar tile to focus after the next change renders (see Sidebar). */
  const [refocus, setRefocus] = useState<{ botId: string }>();
  const [activityError, setActivityError] = useState<string>();
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  /** The stored settings have arrived: until then, whether to onboard isn't known. */
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [settingsError, setSettingsError] = useState<string>();
  /** Open Settings: which page, and for Models & keys, which bot. */
  const [settingsOpen, setSettingsOpen] = useState<{ page: SettingsPage; botId?: string }>();
  // The team (issue 286), when the gateway has accounts: the Team page, share switches and author names.
  const team = useTeam();
  // Settings › Voice is there only when voice chat works here (#36).
  const voiceOn = useVoice() !== undefined;
  const knowledgeOn = useKnowledge();
  const pill = useRef<HTMLButtonElement>(null);
  // The latest values, for the activity listener, which outlives renders.
  const selectedNow = useRef(selected);
  // With a group chat open, no bot's own chat is being read.
  selectedNow.current = openRoom ? undefined : selected;
  const activityNow = useRef<BotActivity[]>([]);

  useEffect(() => {
    let live = true;
    (async () => {
      const info = await platform().gateway.connection();
      if (!live) return;
      setConnection(info);
      if (!info.ok) return;
      const list = await call("listBots");
      if (!live) return;
      setBots(list);
      setSelected((current) => current ?? list[0]?.id);
      platform().ready(list.length);
      // Only labels for the panel: a failure here mustn't block the chat.
      call("listProviders").then(
        (p) => {
          if (live) setProviders(p);
        },
        (err: unknown) => console.warn("Couldn't list providers:", err),
      );
    })().catch((err: unknown) => {
      if (live) setError(message(err));
    });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    platform()
      .version()
      .then(setVersion, (err: unknown) => {
        console.warn("Couldn't read the app's version:", err);
        setVersion(null);
      });
  }, []);

  useEffect(() => {
    const updates = platform().updates;
    if (!updates) return;
    let live = true;
    const stop = updates.onStatus(setUpdateStatus);
    updates.get().then(
      (s) => {
        if (live) setUpdateStatus(s);
      },
      (err: unknown) => console.warn("Couldn't read the update status:", err),
    );
    return () => {
      live = false;
      stop();
    };
  }, []);

  const shownPill = updatePill(updateStatus, hiddenPills);

  /** An install under way: a double click mustn't start a second. */
  const installing = useRef(false);

  /** Installs a downloaded update, or (macOS) opens its download. Rejects with a message to show. */
  const installUpdate = useCallback(async () => {
    if (installing.current) return;
    installing.current = true;
    let started: boolean;
    try {
      // A shell without updates never shows an update to install.
      started = (await platform().updates?.install()) ?? false;
    } catch (err) {
      console.warn("Couldn't start the update:", err);
      throw new Error("Couldn't start the update. Try again in a moment.");
    } finally {
      installing.current = false;
    }
    if (!started) throw new Error("That update isn't ready any more. Check for updates in Settings.");
  }, []);

  /** Where focus was when the restart confirmation opened, to give it back on Cancel. */
  const beforeRestart = useRef<Element | null>(null);

  /**
   * Restart to Update, from the pill or Settings: asks first while bots are working, since a restart stops them.
   * Rejects (with a message) only when it tried to install at once and couldn't; the caller shows it where it is.
   */
  const restartToUpdate = useCallback(async () => {
    const working = bots.filter((b) => activityNow.current.some((a) => a.botId === b.id && a.running));
    const text = restartWarning(working.map((b) => b.name));
    if (!text) return installUpdate();
    beforeRestart.current = document.activeElement;
    setRestarting({ text, busy: false });
  }, [bots, installUpdate]);

  // The update moved on (a new check, a failure) while the confirmation was open: there's nothing to restart for.
  useEffect(() => {
    if (updateStatus.state !== "ready") setRestarting(undefined);
  }, [updateStatus]);

  /** A failure from the pill's button, shown above the chat until the update status changes. */
  const [pillError, setPillError] = useState<string>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: clears on each new status, by design.
  useEffect(() => setPillError(undefined), [updateStatus]);

  useEffect(() => {
    platform()
      .settings.get()
      .then(
        (s) => {
          setSettings(s);
          setSettingsLoaded(true);
        },
        // Without them, onboarding stays off: better than asking someone who set up long ago.
        (err: unknown) => console.warn("Couldn't read settings:", err),
      );
    const stopChange = platform().settings.onChange(setSettings);
    const stopOpen = platform().settings.onOpen((page) =>
      setSettingsOpen((open) => (page ? { page } : (open ?? { page: "general" }))),
    );
    return () => {
      stopChange();
      stopOpen();
    };
  }, []);

  const changeSettings = useCallback(async (patch: Partial<AppSettings>) => {
    try {
      setSettings(await platform().settings.set(patch));
      setSettingsError(undefined);
    } catch (err) {
      setSettingsError(`Couldn't save the setting: ${message(err)}`);
    }
  }, []);

  /** Onboarding is over (finished or put off). Saving can fail; the flow closes anyway and returns next launch. */
  const endOnboarding = useCallback(async () => {
    setSettingsOpen(undefined); // a Settings shortcut pressed during the flow mustn't pop up over the chat
    try {
      setSettings(await platform().settings.set({ onboarded: true }));
    } catch (err) {
      console.error("Couldn't save that onboarding is done:", err);
      setSettings((s) => ({ ...s, onboarded: true }));
    }
  }, []);

  const connected = connection?.ok === true;
  // Only the latest answer counts: an older one arriving late mustn't show a room as still answering.
  const roomsAsked = useRef(0);
  const reloadRooms = useCallback(async () => {
    const asked = ++roomsAsked.current;
    try {
      const list = await call("listRooms");
      if (asked === roomsAsked.current) setRooms(list);
    } catch (err) {
      console.warn("Couldn't read the group chats:", err);
    }
  }, []);
  useEffect(() => {
    if (!connected) return;
    return platform().gateway.activity((event) => {
      if (event.kind === "activity") {
        const before = activityNow.current;
        activityNow.current = event.bots;
        noteActivity(before, event.bots);
        setActivity(event.bots);
        void reloadRooms();
        setUnread((u) => nextUnread(u, before, event.bots, selectedNow.current));
        setActivityError(undefined);
      } else if (event.kind === "ended") {
        // No more updates: show nothing rather than a state that may be stale ("working" forever).
        noteActivity(activityNow.current, []);
        activityNow.current = [];
        setActivity([]);
        if (event.error) setActivityError(`Bot status stopped updating: ${event.error}`);
      }
    });
  }, [connected, reloadRooms]);

  const select = useCallback((botId: string) => {
    setSelected(botId);
    setOpenRoom(undefined);
    setUnread((u) => {
      if (!u.has(botId)) return u;
      const next = new Set(u);
      next.delete(botId);
      return next;
    });
  }, []);

  const closePanel = useCallback(() => {
    setPanelOpen(false);
    // Back to where the user opened it from.
    requestAnimationFrame(() => pill.current?.focus());
  }, []);

  const rename = useCallback(async (botId: string, name: string) => {
    try {
      const updated = await call("updateBot", botId, { name });
      setBots((list) => list.map((b) => (b.id === updated.id ? updated : b)));
      setRenameError(undefined);
    } catch (err) {
      setRenameError(failText("Couldn't rename", err));
      throw err;
    }
  }, []);

  /** Shares a bot or its computer with the team, or makes it private (issue 286). */
  const share = useCallback(
    async (botId: string, what: "bot" | "computer", shared: boolean) => {
      const visibility = shared ? "team" : "private";
      const sharing = await call(what === "bot" ? "setBotSharing" : "setComputerSharing", botId, visibility);
      setBots((list) =>
        list.map((b) =>
          b.id !== botId
            ? b
            : what === "bot"
              ? // A private bot's computer is private too: its switch goes off with it.
                {
                  ...b,
                  sharing,
                  ...(shared ? {} : { computerSharing: { ...sharing, visibility: "private" as const } }),
                }
              : { ...b, computerSharing: sharing },
        ),
      );
      if (what === "bot" && !shared && bots.find((b) => b.id === botId)?.computerSharing?.visibility === "team") {
        await call("setComputerSharing", botId, "private");
      }
    },
    [bots],
  );

  const mainId = bots[0]?.id;
  const replaceBot = useCallback((updated: PublicBot) => {
    setBots((list) => list.map((b) => (b.id === updated.id ? updated : b)));
  }, []);

  const menuAction = useCallback(
    async (bot: PublicBot, action: MenuAction) => {
      setBotError(undefined);
      try {
        if (action === "delete") return setDeleting({ bot, busy: false });
        if (action === "start-fresh") return setFreshening({ bot, busy: false });
        if (action === "copy-id") return await navigator.clipboard.writeText(bot.id);
        if (action === "make-main") {
          const updated = await call("updateBot", bot.id, { main: true });
          // The gateway moved it first and kept the others in order: the same here.
          setBots((list) => [updated, ...list.filter((b) => b.id !== updated.id)]);
          return;
        }
        const patch =
          action === "pin" || action === "unpin" ? { pinned: action === "pin" } : { hidden: action === "hide" };
        replaceBot(await call("updateBot", bot.id, patch));
        // A hidden bot has no tile to show which chat is open: go to the main bot, as after a delete.
        if (action === "hide") setSelected((current) => afterDelete(mainId, bot.id, current));
      } catch (err) {
        setBotError(failText(`Couldn't ${action === "copy-id" ? "copy the bot ID" : "change the bot"}`, err));
      }
    },
    [replaceBot, mainId],
  );

  const createBot = useCallback(
    async (input: { name: string; avatar: { shape: AvatarShape; color: AvatarColor } }) => {
      const created = await call("createBot", input);
      setBots((list) => [...list, created]);
      setCreating(false);
      select(created.id);
      setRefocus({ botId: created.id });
    },
    [select],
  );

  /** Avatar saves, one at a time and in order, so quick picks can't land out of order; the last one wins. */
  const avatarSaves = useRef<Promise<void>>(Promise.resolve());
  const avatarLatest = useRef(0);
  const changeAvatar = useCallback(
    (botId: string, avatar: { shape: AvatarShape; color: AvatarColor }) => {
      const n = ++avatarLatest.current;
      avatarSaves.current = avatarSaves.current.then(async () => {
        try {
          const updated = await call("updateBot", botId, { avatar });
          if (n === avatarLatest.current) replaceBot(updated);
          setBotError(undefined);
        } catch (err) {
          setBotError(failText("Couldn't change the avatar", err));
        }
      });
    },
    [replaceBot],
  );

  const confirmDelete = useCallback(async () => {
    if (!deleting) return;
    const { bot } = deleting;
    setDeleting({ bot, busy: true });
    try {
      await call("deleteBot", bot.id);
      setSelected((current) => afterDelete(mainId, bot.id, current));
      setBots((list) => list.filter((b) => b.id !== bot.id));
      setDeleting(undefined);
      if (mainId) setRefocus({ botId: mainId });
    } catch (err) {
      // Kept open, so the reason (still working, say) shows where the user is looking.
      setDeleting({ bot, busy: false, error: message(err) });
    }
  }, [deleting, mainId]);

  const confirmFresh = useCallback(async () => {
    if (!freshening) return;
    const { bot } = freshening;
    setFreshening({ bot, busy: true });
    try {
      await call("startFresh", bot.id);
      setFreshening(undefined);
      setRefocus({ botId: bot.id });
    } catch (err) {
      setFreshening({ bot, busy: false, error: message(err) });
    }
  }, [freshening]);

  const connectionInfo = {
    state: connection === undefined ? ("pending" as const) : connection.ok ? ("ok" as const) : ("failed" as const),
    text:
      connection === undefined
        ? "Connecting to the gateway…"
        : connection.ok
          ? `Gateway ${connection.spawned ? "started" : "attached"} at ${connection.url}`
          : connection.error,
  };
  const bot = bots.find((b) => b.id === selected);
  const room = openRoom ? rooms.find((r) => r.id === openRoom) : undefined;
  const showPanel = panelOpen && bot !== undefined;
  const mainBot = bots[0];
  const isMac = navigator.platform.startsWith("Mac");
  /** The bots as the sidebar shows them (hidden ones aside): the order of Go to bot and Previous / next bot. */
  const order = useMemo(() => {
    const { top, rest } = sidebarLayout(bots, false);
    return [...top, ...rest];
  }, [bots]);
  const onboarding = settingsLoaded && !settings.onboarded;
  const anyDialog =
    paletteOpen || shortcutsOpen || creating || !!deleting || !!freshening || !!settingsOpen || !!restarting;

  // The app's keyboard shortcuts (#23): one listener, only while no dialog is open (a dialog keeps its keys).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || anyDialog || onboarding) return;
      // Any dialog or menu on screen keeps the keys, including ones App doesn't track (a chat's confirmation, menus).
      if (document.querySelector("[role=dialog], [role=alertdialog], [role=menu]")) return;
      const hit = matchShortcut(e, isMac);
      if (!hit) return;
      // In a field with text, Alt (Option) + arrows move the caret: they stay the field's.
      const field = e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement ? e.target : null;
      if ((hit.action === "previous-bot" || hit.action === "next-bot") && field && field.value !== "") return;
      e.preventDefault();
      switch (hit.action) {
        case "search":
          return setPaletteOpen(true);
        case "new-bot":
          return setCreating(true);
        case "shortcuts":
          return setShortcutsOpen(true);
        case "focus-chat":
          return document.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus();
        case "details":
          return panelOpen ? closePanel() : setPanelOpen(true);
        case "go-to-bot": {
          const target = order[hit.index ?? 0];
          if (target) select(target.id);
          return;
        }
        case "previous-bot":
        case "next-bot": {
          if (order.length === 0) return;
          const at = order.findIndex((b) => b.id === selected);
          const step = hit.action === "next-bot" ? 1 : -1;
          // From a bot that isn't in the list (a hidden one), next is the first and previous the last.
          const from = at < 0 ? (step > 0 ? -1 : order.length) : at;
          const target = order[(from + step + order.length) % order.length];
          if (target) select(target.id);
          return;
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [anyDialog, onboarding, isMac, order, selected, select, panelOpen, closePanel]);

  const jumped = useCallback(() => setJump(undefined), []);

  // A notification or a link opens a chat at an entry (issue 177), as a search result does.
  useEffect(
    () =>
      platform().onOpenChat?.((botId, entryId) => {
        select(botId);
        if (entryId) setJump((j) => ({ botId, entryId, n: (j?.n ?? 0) + 1 }));
      }),
    [select],
  );

  const choose = useCallback(
    (choice: PaletteChoice) => {
      setPaletteOpen(false);
      if (choice.kind === "bot") return select(choice.botId);
      if (choice.kind === "message") {
        const { botId, entryId, threadId } = choice.hit;
        select(botId);
        setJump((j) => ({ botId, entryId, ...(threadId ? { threadId } : {}), n: (j?.n ?? 0) + 1 }));
        return;
      }
      switch (choice.id) {
        case "new-bot":
          return setCreating(true);
        case "shortcuts":
          return setShortcutsOpen(true);
        case "settings":
          return setSettingsOpen({ page: "general" });
        case "models":
          return setSettingsOpen({ page: "models", ...(selected ? { botId: selected } : {}) });
        case "usage":
          return setSettingsOpen({ page: "usage" });
        case "start-fresh": {
          const current = bots.find((b) => b.id === selected);
          if (current) setFreshening({ bot: current, busy: false });
          return;
        }
      }
    },
    [select, selected, bots],
  );

  // Not tied to the connection: a gateway blip mustn't unmount the flow and lose what's been entered.
  if (settingsLoaded && !settings.onboarded && mainBot) {
    return (
      <Onboarding
        bot={mainBot}
        onDone={async (updated) => {
          setBots((list) => list.map((b) => (b.id === updated.id ? updated : b)));
          select(updated.id);
          await endOnboarding();
        }}
        onSkip={() => void endOnboarding()}
      />
    );
  }

  return (
    <div
      className="shell"
      data-panel={showPanel ? "open" : "closed"}
      data-drawer={drawerOpen ? "open" : undefined}
      onClickCapture={(e) => {
        // Choosing anything in the drawer (a bot, a room, Settings) closes it; a long press opens a menu and keeps it.
        if (drawerOpen && e.target instanceof Element && e.target.closest(".sidebar button")) setDrawerOpen(false);
      }}
    >
      {drawerOpen && <div className="drawer-scrim" aria-hidden="true" onClick={() => setDrawerOpen(false)} />}
      <Sidebar
        bots={bots}
        selected={selected}
        activity={activity}
        unread={unread}
        connection={connectionInfo}
        onSelect={select}
        onOpenSettings={() => setSettingsOpen({ page: "general" })}
        update={sidebarUpdate(updateStatus)}
        onOpenUpdates={() => setSettingsOpen({ page: "updates" })}
        onNewBot={() => setCreating(true)}
        onMenuAction={menuAction}
        refocus={refocus}
        onRefocus={setRefocus}
        rooms={rooms}
        selectedRoom={openRoom}
        onSelectRoom={(roomId) => {
          setOpenRoom(roomId);
          void reloadRooms();
        }}
        onNewRoom={() => setCreatingRoom(true)}
      />
      <main className="chat">
        {connection?.ok === false && (
          <p className="banner" role="alert">
            {connection.error}
          </p>
        )}
        {[error, activityError, renameError, botError, pillError].map(
          (text) =>
            text && (
              <p key={text} className="banner" role="alert">
                {text}
              </p>
            ),
        )}
        {room ? (
          <RoomChat
            key={room.id}
            room={room}
            menu={<PhoneMenuButton open={drawerOpen} onToggle={toggleDrawer} />}
            bots={bots}
            settings={settings}
            onChanged={() => void reloadRooms()}
            onDeleted={() => {
              setOpenRoom(undefined);
              void reloadRooms();
            }}
          />
        ) : bot ? (
          <Chat
            key={bot.id}
            bot={bot}
            pill={pill}
            menu={<PhoneMenuButton open={drawerOpen} onToggle={toggleDrawer} />}
            panelOpen={showPanel}
            onTogglePanel={() => (panelOpen ? closePanel() : setPanelOpen(true))}
            settings={settings}
            jump={jump?.botId === bot.id ? jump : undefined}
            onJumped={jumped}
            update={
              shownPill && (
                <UpdatePill
                  pill={shownPill}
                  onAction={() => {
                    const run = shownPill.action?.kind === "restart" ? restartToUpdate() : installUpdate();
                    run.catch((err: unknown) => setPillError(message(err)));
                  }}
                  onHide={() => setHiddenPills((keys) => new Set([...keys, shownPill.key]))}
                />
              )
            }
          />
        ) : (
          connected && <p className="muted">No bot selected.</p>
        )}
      </main>
      {creatingRoom && (
        <RoomDialog
          bots={bots}
          onSave={async (form) => {
            const made = await call("createRoom", form);
            setCreatingRoom(false);
            await reloadRooms();
            setOpenRoom(made.id);
          }}
          onClose={() => {
            setCreatingRoom(false);
            requestAnimationFrame(() =>
              document.querySelector<HTMLButtonElement>("[aria-label='New group chat']")?.focus(),
            );
          }}
        />
      )}
      {showPanel && !room && (
        <BotPanel
          bot={bot}
          running={activity.some((a) => a.botId === bot.id && a.running)}
          providerLabel={providers.find((p) => p.id === bot.provider)?.label ?? bot.provider}
          onClose={closePanel}
          onRename={(name) => rename(bot.id, name)}
          onAvatar={(avatar) => changeAvatar(bot.id, avatar)}
          onChangeModel={() => setSettingsOpen({ page: "models", botId: bot.id })}
          {...(team?.me ? { onShare: (what, shared) => share(bot.id, what, shared), onBotChanged: replaceBot } : {})}
        />
      )}
      {creating && (
        <CreateBotDialog
          defaultColor={freeColor(bots)}
          onCreate={createBot}
          onCancel={() => {
            setCreating(false);
            requestAnimationFrame(() => document.querySelector<HTMLButtonElement>("[aria-label='New bot']")?.focus());
          }}
        />
      )}
      {deleting && (
        <DeleteBotDialog
          name={deleting.bot.name}
          busy={deleting.busy}
          error={deleting.error}
          onConfirm={() => void confirmDelete()}
          onCancel={() => {
            const id = deleting.bot.id;
            setDeleting(undefined);
            setRefocus({ botId: id });
          }}
        />
      )}
      {paletteOpen && (
        <SearchPalette
          bots={order}
          currentBotName={bot?.name}
          onChoose={choose}
          onClose={() => setPaletteOpen(false)}
        />
      )}
      {shortcutsOpen && <ShortcutsDialog isMac={isMac} onClose={() => setShortcutsOpen(false)} />}
      {freshening && (
        <ConfirmDialog
          title="Start a new conversation?"
          text={`${freshening.bot.name} won't remember this conversation. It stays here to read, and ${freshening.bot.name}'s files and settings are kept.`}
          confirmLabel="Start fresh"
          busyLabel="Starting…"
          busy={freshening.busy}
          error={freshening.error}
          onConfirm={() => void confirmFresh()}
          onCancel={() => {
            const id = freshening.bot.id;
            setFreshening(undefined);
            setRefocus({ botId: id });
          }}
        />
      )}
      {settingsOpen && (
        <SettingsDialog
          page={settingsOpen.page}
          voice={voiceOn}
          knowledge={knowledgeOn}
          team={!!team?.me}
          onPage={(page) => setSettingsOpen((open) => ({ ...open, page }))}
          onClose={() => {
            setSettingsOpen(undefined);
            setSettingsError(undefined); // an old failure shouldn't greet the next visit
          }}
        >
          {settingsError && (
            <p className="banner" role="alert">
              {settingsError}
            </p>
          )}
          {settingsOpen.page === "general" ? (
            <GeneralPage settings={settings} version={version} onChange={(patch) => void changeSettings(patch)} />
          ) : settingsOpen.page === "team" ? (
            <TeamPage bots={bots} />
          ) : settingsOpen.page === "computer" ? (
            <ComputerPage />
          ) : settingsOpen.page === "permissions" ? (
            <PermissionsPage />
          ) : settingsOpen.page === "apps" ? (
            <ConnectorsPage bots={bots} />
          ) : settingsOpen.page === "vault" ? (
            <VaultPage bots={bots} />
          ) : settingsOpen.page === "mailboxes" ? (
            <MailboxesPage />
          ) : settingsOpen.page === "bridges" ? (
            <BridgesPage bots={bots} onShare={(id, shared) => call("setBridgeShared", id, shared)} />
          ) : settingsOpen.page === "routines" ? (
            <RoutinesPage bots={bots} />
          ) : settingsOpen.page === "memory" ? (
            <MemoryPage bots={bots} />
          ) : settingsOpen.page === "skills" ? (
            <SkillsPage />
          ) : settingsOpen.page === "voice" ? (
            <VoicePage />
          ) : settingsOpen.page === "usage" ? (
            <UsagePage bots={bots} />
          ) : settingsOpen.page === "updates" ? (
            <UpdatesPage
              settings={settings}
              version={version}
              status={updateStatus}
              onChange={(patch) => void changeSettings(patch)}
              onRestart={restartToUpdate}
            />
          ) : (
            <ModelsPage
              bots={bots}
              initialBotId={settingsOpen.botId ?? selected}
              onBotChanged={(updated) => setBots((list) => list.map((b) => (b.id === updated.id ? updated : b)))}
              onProvidersChanged={setProviders}
            />
          )}
        </SettingsDialog>
      )}
      {/* After Settings: Restart to Update can open it from there, and it must be on top. */}
      {restarting && (
        <ConfirmDialog
          title="Restart to update?"
          text={restarting.text}
          confirmLabel="Restart anyway"
          busyLabel="Restarting…"
          busy={restarting.busy}
          error={restarting.error}
          onConfirm={() => {
            setRestarting((r) => r && { ...r, busy: true, error: undefined });
            // On success the app quits; the dialog only needs to handle a failure to start.
            installUpdate().catch((err: unknown) =>
              setRestarting((r) => r && { ...r, busy: false, error: message(err) }),
            );
          }}
          onCancel={() => {
            setRestarting(undefined);
            // Back to what opened it (the pill, or Settings' button), so Settings keeps its keyboard handling.
            const back = beforeRestart.current;
            if (back instanceof HTMLElement && back.isConnected) back.focus();
          }}
        />
      )}
    </div>
  );
}

function Chat({
  bot,
  pill,
  menu,
  panelOpen,
  onTogglePanel,
  settings,
  jump,
  onJumped,
  update,
}: {
  bot: PublicBot;
  pill: RefObject<HTMLButtonElement | null>;
  /** The phone's menu button (issue 174), first in the header. */
  menu?: ReactNode;
  panelOpen: boolean;
  onTogglePanel(): void;
  settings: AppSettings;
  /** A message to show: opens its thread if it's in one, scrolls to it and highlights it. */
  jump?: { entryId: string; threadId?: string; n: number };
  /** The jump was shown, and is done with. */
  onJumped(): void;
  /** The update pill (issue 136), just above the composer. */
  update?: ReactNode;
}) {
  const [view] = useState(() => new TranscriptView());
  const entries = useSyncExternalStore(
    useCallback((onChange) => view.subscribe(onChange), [view]),
    () => view.entries(),
  );
  const [stream, setStream] = useState<StreamState | "ended">("connecting");
  const [problem, setProblem] = useState<string>();
  /** Sent messages not yet back from the gateway. */
  const [pending, setPending] = useState<PendingMessage[]>([]);
  /** The open thread, by its root message's id; the main chat when undefined. */
  const [thread, setThread] = useState<string>();
  // A jump from the palette opens the message's conversation: its thread, or the main chat.
  useEffect(() => {
    if (jump) setThread(jump.threadId);
  }, [jump]);
  const focus = useMemo(
    () => (jump && jump.threadId === thread ? { entryId: jump.entryId, n: jump.n } : undefined),
    [jump, thread],
  );
  /** The message being rolled back to, while its confirmation is open. */
  const [rolling, setRolling] = useState<{ entry: TranscriptEntry; busy: boolean; error?: string }>();
  /** A rolled-back message's text, for the composer. */
  const [fill, setFill] = useState<{ text: string; n: number }>();

  useEffect(() => {
    // Resume from what's already held, so a re-subscribe (StrictMode, a reload of this view) repeats nothing.
    return platform().gateway.subscribe(bot.id, view.cursor, (event) => {
      if (event.kind === "entry") {
        view.apply(event.entry);
      } else if (event.kind === "state") {
        setStream(event.state);
        if (event.state === "live") setProblem(undefined);
      } else if (event.kind === "error") {
        setProblem(event.message);
      } else if (event.kind === "ended") {
        setStream("ended");
        if (event.error) setProblem(event.error);
      }
    });
  }, [bot.id, view]);

  // Forget pending messages once the gateway's copy has arrived.
  useEffect(() => {
    setPending((list) => {
      if (list.length === 0) return list;
      const left = list.filter((p) => !isConfirmed(p, entries));
      return left.length === list.length ? list : left;
    });
  }, [entries]);

  // Any run keeps the bot busy, wherever it is (one run at a time): the main chat can't send during a thread's run.
  const lastRun = entries.findLast((e) => e.body.kind === "run");
  const busy = lastRun?.body.kind === "run" && lastRun.body.state === "running";
  const shown = useMemo(() => conversation(entries, thread), [entries, thread]);
  const replies = useMemo(() => replyCounts(entries), [entries]);
  const waiting = useMemo(() => waitingThreads(entries), [entries]);
  const shownPending = useMemo(() => pending.filter((p) => p.threadId === thread), [pending, thread]);

  // A thread whose root was rolled back (perhaps in another window) has nothing to show: back to the chat. Only a root
  // that's there and hidden counts: while the transcript is still arriving, the root may simply not be in yet.
  // biome-ignore lint/correctness/useExhaustiveDependencies: entries is the trigger; the view changes in place.
  useEffect(() => {
    if (thread !== undefined && view.get(thread)?.hidden) setThread(undefined);
  }, [thread, entries, view]);

  const context = useMemo<RowContext>(
    () => ({
      botId: bot.id,
      botName: bot.name,
      botAvatar: bot.avatar,
      answerApproval: (entry: TranscriptEntry, allow: boolean, reason?: string) =>
        call("answerApproval", bot.id, entry.id, allow ? { allow } : { allow, reason: reason ?? "" }).catch(
          (err: unknown) => {
            setProblem(message(err));
            throw err;
          },
        ),
      answerLocalApproval: (
        entry: TranscriptEntry,
        card: LocalCardInput,
        allow: boolean,
        reason?: string,
        remember?: boolean,
      ) =>
        call(
          "answerLocalApproval",
          bot.id,
          entry.id,
          allow ? { allow } : { allow, reason: reason ?? "" },
          card,
          remember === true,
        ).catch((err: unknown) => {
          setProblem(message(err));
          throw err;
        }),
      answerChoice: (entry: TranscriptEntry, answer: string) =>
        call("answerChoice", bot.id, entry.id, answer).catch((err: unknown) => {
          setProblem(message(err));
          throw err;
        }),
      // The card shows the reason itself, next to what the user filled in.
      answerCard: (entry: TranscriptEntry, answer: CardAnswerIn) => call("answerCard", bot.id, entry.id, answer),
      resumeRun: (entry: TranscriptEntry) =>
        call("resumeRun", bot.id, entry.id, [...RENDERED_CARD_KINDS]).catch((err: unknown) => setProblem(message(err))),
      openThread: (entry: TranscriptEntry) => setThread(entry.id),
      rollBack: (entry: TranscriptEntry) => setRolling({ entry, busy: false }),
      react: (entry: TranscriptEntry, emoji: string, on: boolean) =>
        call("react", bot.id, entry.id, emoji, on).catch((err: unknown) => setProblem(message(err))),
      rate: (entry: TranscriptEntry, vote: "up" | "down" | null) =>
        call("rate", bot.id, entry.id, vote).catch((err: unknown) => setProblem(message(err))),
      copy: (text: string) =>
        navigator.clipboard.writeText(text).catch((err: unknown) => {
          setProblem(`Couldn't copy: ${message(err)}`);
          throw err;
        }),
    }),
    [bot.id, bot.name, bot.avatar],
  );

  const confirmRollBack = useCallback(async () => {
    if (!rolling) return;
    const { entry } = rolling;
    setRolling({ entry, busy: true });
    try {
      const text = await call("rollBack", bot.id, entry.id);
      setRolling(undefined);
      setFill((f) => ({ text, n: (f?.n ?? 0) + 1 }));
    } catch (err) {
      setRolling({ entry, busy: false, error: message(err) });
    }
  }, [rolling, bot.id]);

  /** Runs a gateway call; a failure shows in the banner and is re-thrown so the caller keeps its state. */
  const report = useCallback(async (run: () => Promise<unknown>) => {
    try {
      await run();
      setProblem(undefined);
    } catch (err) {
      setProblem(message(err));
      throw err;
    }
  }, []);

  /** Shows the message at once (pending), then sends it; the gateway's copy replaces it by nonce. */
  const send = useCallback(
    async (text: string) => {
      const nonce = crypto.randomUUID();
      setPending((list) => [...list, { nonce, text, at: Date.now(), ...(thread ? { threadId: thread } : {}) }]);
      try {
        let entryId = "";
        await report(async () => {
          // Every message says which card kinds this app can show, so the bot knows what it may post.
          entryId = await call("sendMessage", bot.id, text, nonce, thread, [...RENDERED_CARD_KINDS]);
        });
        // The id matches the entry even if this gateway doesn't echo nonces.
        if (entryId) setPending((list) => list.map((p) => (p.nonce === nonce ? { ...p, entryId } : p)));
      } catch (err) {
        setPending((list) => list.filter((p) => p.nonce !== nonce)); // the draft is kept instead
        throw err;
      }
    },
    [bot.id, report, thread],
  );

  // Voice chat (#36): on when this device and the gateway have it; a voice turn's reply is spoken when it's done.
  const voiceLanguages = useVoice();
  const spoken = useSpokenReply(bot.id, entries);
  const voiceTurn = useCallback(
    async (clip: { data: Uint8Array; mimeType: string }) => {
      await report(async () => {
        const r = await call("voiceTurn", bot.id, clip.data, clip.mimeType, bot.voice?.language);
        spoken.awaitReply(r.entryId);
      });
    },
    [bot.id, bot.voice?.language, report, spoken],
  );
  const backToChat = useCallback(() => setThread(undefined), []);
  const consumeFill = useCallback(() => setFill(undefined), []);

  // Teach a task (issue 264): from the composer's + menu, in the main chat, where the device and gateway can.
  const canTeach = useTeachAvailable(bot.id);
  // Where the bot also answers (issue 326): Slack, Telegram, Discord or Teams chats linked to it.
  const bridged = useBridgedApps(bot.id);
  const teachButton = useRef<HTMLButtonElement>(null);
  const [teaching, setTeaching] = useState<TeachInfo>();
  const openTeach = useCallback(() => {
    // Asked again: the model roles may have changed since the chat opened.
    teachInfo(bot.id).then(setTeaching, (err: unknown) => setProblem(message(err)));
  }, [bot.id]);
  const closeTeach = useCallback(() => {
    setTeaching(undefined);
    teachButton.current?.focus();
  }, []);
  const teach = useMemo(() => ({ onOpen: openTeach, button: teachButton }), [openTeach]);

  return (
    <div className="chat-body" data-bot-color={colorOf(bot)}>
      <header className="chat-header">
        {menu}
        {thread !== undefined && (
          <button type="button" className="back-to-chat" onClick={backToChat}>
            <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M10 3.5L5.5 8l4.5 4.5" />
            </svg>
            Back to chat
          </button>
        )}
        <h2 className="chat-title">
          {/* The name pill opens the bot panel, as in the reference. */}
          <button
            ref={pill}
            type="button"
            className="name-pill"
            aria-expanded={panelOpen}
            aria-controls={panelOpen ? PANEL_ID : undefined}
            title={panelOpen ? "Hide bot details" : "Show bot details"}
            onClick={onTogglePanel}
          >
            <Avatar avatar={bot.avatar} size="small" botId={bot.id} />
            <span className="name">{bot.name}</span>
            {/* Shown on hover and focus, as in the reference: the pill opens the bot's details. */}
            <svg className="icon name-chevron" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M6 3.5L10.5 8 6 12.5" />
            </svg>
          </button>
          {thread !== undefined && <span className="chat-subtitle">Thread</span>}
          {bridged.length > 0 && <span className="chat-bridged">Also in {bridged.join(" · ")}</span>}
        </h2>
      </header>
      <Transcript
        // Keys unique among the siblings (the composer has its own): each view mounts afresh, scrolled to its end.
        key={`transcript:${thread ?? "main"}`}
        entries={shown}
        pending={shownPending}
        context={context}
        thread={thread}
        replies={replies}
        waiting={waiting}
        focus={focus}
        onFocused={onJumped}
        label={thread === undefined ? `Conversation with ${bot.name}` : `Thread with ${bot.name}`}
      />
      {problem ? (
        <p className="banner" role="alert">
          {problem}
        </p>
      ) : (
        stream === "reconnecting" && (
          <p className="banner" role="status">
            Reconnecting to the gateway…
          </p>
        )
      )}
      {update}
      <Composer
        key={`composer:${thread ?? "main"}`}
        draftKey={thread === undefined ? bot.id : `${bot.id}#${thread}`}
        placeholder={thread === undefined ? `Message ${bot.name}` : "Reply in thread"}
        busy={busy}
        onSend={(text) => {
          spoken.stop();
          return send(text);
        }}
        onStop={() => {
          spoken.stop();
          return report(() => call("interrupt", bot.id));
        }}
        onEscape={thread === undefined ? undefined : backToChat}
        voice={
          voiceLanguages
            ? {
                ...(bot.voice?.language ? { language: bot.voice.language } : {}),
                // A voice turn goes to the main chat, like the gateway's voice route.
                ...(thread === undefined ? { turn: voiceTurn } : {}),
              }
            : undefined
        }
        fill={fill}
        onFilled={consumeFill}
        sendWithCtrlEnter={settings.sendWithCtrlEnter}
        spellcheck={settings.spellcheck}
        {...(canTeach && thread === undefined ? { teach } : {})}
      />
      {teaching && <TeachDialog botId={bot.id} botName={bot.name} info={teaching} onClose={closeTeach} />}
      {rolling && (
        <ConfirmDialog
          title="Roll back to this message?"
          text={`This message and everything after it are hidden, and ${bot.name} forgets them. Your message goes back in the message box to change and send again. Files ${bot.name} changed stay changed.`}
          confirmLabel="Roll back"
          busyLabel="Rolling back…"
          busy={rolling.busy}
          error={rolling.error}
          onConfirm={() => void confirmRollBack()}
          onCancel={() => {
            setRolling(undefined);
            document.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus();
          }}
        />
      )}
    </div>
  );
}
