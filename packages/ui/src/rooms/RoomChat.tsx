// A group chat (issue 37): its chat with each bot under its name, @ suggestions, and the room's menu.

import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { StreamState } from "../../../client/src/subscribe.ts";
import { TranscriptView } from "../../../client/src/transcript-view.ts";
import type { CardAnswerIn, PublicBot, PublicRoom, TranscriptEntry } from "../../../contracts/src/index.ts";
import type { AppSettings } from "../../../contracts/src/settings.ts";
import { RENDERED_CARD_KINDS } from "../chat/Card.tsx";
import type { RowContext } from "../chat/ChatRow.tsx";
import { Composer } from "../chat/Composer.tsx";
import { conversation, isConfirmed, type PendingMessage } from "../chat/rows.ts";
import { Transcript } from "../chat/Transcript.tsx";
import { call } from "../gateway.ts";
import { platform } from "../platform.ts";
import { Avatar } from "../shell/Avatar.tsx";
import { ConfirmDialog } from "../shell/BotMenu.tsx";
import { PopupMenu } from "../shell/PopupMenu.tsx";
import { RoomDialog } from "./RoomDialog.tsx";
import { roomBots } from "./room-view.ts";
import "./rooms.css";

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
const nothing = async () => {};

type MenuKey = "edit" | "delete";

export function RoomChat({
  room,
  bots,
  settings,
  onChanged,
  onDeleted,
  update,
  menu,
}: {
  room: PublicRoom;
  bots: readonly PublicBot[];
  settings: AppSettings;
  /** The room was changed: the app reads the rooms again. */
  onChanged(): void;
  onDeleted(): void;
  update?: ReactNode;
  /** The phone's menu button (issue 174), first in the header. */
  menu?: ReactNode;
}) {
  const [view] = useState(() => new TranscriptView());
  const entries = useSyncExternalStore(
    useCallback((onChange) => view.subscribe(onChange), [view]),
    () => view.entries(),
  );
  const [stream, setStream] = useState<StreamState | "ended">("connecting");
  const [problem, setProblem] = useState<string>();
  const [pending, setPending] = useState<PendingMessage[]>([]);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number }>();
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState<{ busy: boolean; error?: string }>();
  const menuButton = useRef<HTMLButtonElement | null>(null);
  const members = useMemo(() => roomBots(room, bots), [room, bots]);

  useEffect(() => {
    return platform().gateway.subscribeRoom(room.id, view.cursor, (event) => {
      if (event.kind === "entry") view.apply(event.entry);
      else if (event.kind === "state") {
        setStream(event.state);
        if (event.state === "live") setProblem(undefined);
      } else if (event.kind === "error") setProblem(event.message);
      else if (event.kind === "ended") {
        setStream("ended");
        if (event.error) setProblem(event.error);
      }
    });
  }, [room.id, view]);

  useEffect(() => {
    setPending((list) => {
      if (list.length === 0) return list;
      const left = list.filter((p) => !isConfirmed(p, entries));
      return left.length === list.length ? list : left;
    });
  }, [entries]);

  const shown = useMemo(() => conversation(entries), [entries]);
  const busy = room.running || entries.some((e) => e.body.kind === "run" && e.body.state === "running");

  const report = useCallback((err: unknown) => {
    setProblem(message(err));
    throw err;
  }, []);

  const context = useMemo<RowContext>(
    () => ({
      botId: room.id,
      botName: room.name,
      botAvatar: members[0]?.avatar ?? { shape: "circle", color: "purple" },
      speakers: new Map(bots.map((b) => [b.id, { name: b.name, avatar: b.avatar }])),
      answerApproval: (entry: TranscriptEntry, allow: boolean, reason?: string) =>
        call("answerRoomApproval", room.id, entry.id, allow ? { allow } : { allow, reason: reason ?? "" }).catch(
          report,
        ),
      // A card about the user's own computer: the helper hears it for the bot that asked, as in its own chat.
      answerLocalApproval: (entry: TranscriptEntry, card, allow: boolean, reason?: string, remember?: boolean) =>
        call(
          "answerRoomLocalApproval",
          room.id,
          entry.speaker ?? "",
          entry.id,
          allow ? { allow } : { allow, reason: reason ?? "" },
          card,
          remember === true,
        ).catch(report),
      answerChoice: (entry: TranscriptEntry, answer: string) =>
        call("answerRoomChoice", room.id, entry.id, answer).catch(report),
      answerCard: (entry: TranscriptEntry, answer: CardAnswerIn) => call("answerRoomCard", room.id, entry.id, answer),
      resumeRun: nothing,
      openThread: () => {},
      rollBack: () => {},
      react: nothing,
      rate: nothing,
      copy: (text: string) =>
        navigator.clipboard.writeText(text).catch((err: unknown) => {
          setProblem(`Couldn't copy: ${message(err)}`);
          throw err;
        }),
    }),
    [room.id, room.name, members, bots, report],
  );

  const send = useCallback(
    async (text: string) => {
      const nonce = crypto.randomUUID();
      setPending((list) => [...list, { nonce, text, at: Date.now() }]);
      try {
        const entryId = await call("sendRoomMessage", room.id, text, nonce, [...RENDERED_CARD_KINDS]);
        setProblem(undefined);
        onChanged();
        if (entryId) setPending((list) => list.map((p) => (p.nonce === nonce ? { ...p, entryId } : p)));
      } catch (err) {
        setPending((list) => list.filter((p) => p.nonce !== nonce));
        setProblem(message(err));
        throw err;
      }
    },
    [room.id, onChanged],
  );

  const stop = useCallback(async () => {
    try {
      await call("interruptRoom", room.id);
      setProblem(undefined);
    } catch (err) {
      setProblem(message(err));
      throw err;
    }
  }, [room.id]);

  const confirmDelete = async () => {
    setDeleting({ busy: true });
    try {
      await call("deleteRoom", room.id);
      setDeleting(undefined);
      onDeleted();
    } catch (err) {
      setDeleting({ busy: false, error: message(err) });
    }
  };

  const few = members.length < 2;
  return (
    <div className="chat-body" data-bot-color={members[0]?.avatar.color}>
      <header className="chat-header">
        {menu}
        <h2 className="chat-title">
          <button
            ref={menuButton}
            type="button"
            className="name-pill room-pill"
            aria-haspopup="menu"
            title="Group chat options"
            onClick={(e) => {
              const box = e.currentTarget.getBoundingClientRect();
              setMenuAt({ x: box.left, y: box.bottom + 4 });
            }}
          >
            <span className="room-faces" aria-hidden="true">
              {members.slice(0, 3).map((b) => (
                <Avatar key={b.id} avatar={b.avatar} size="small" botId={b.id} />
              ))}
            </span>
            <span className="name">{room.name}</span>
            <svg className="icon name-chevron" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M4 6.5L8 10.5 12 6.5" />
            </svg>
          </button>
          <span className="chat-subtitle">{members.map((b) => b.name).join(", ")}</span>
        </h2>
      </header>
      <Transcript
        key={`room:${room.id}`}
        entries={shown}
        pending={pending}
        context={context}
        room
        label={`Group chat ${room.name}`}
      />
      {few && (
        <p className="banner" role="status">
          This group chat needs at least 2 bots. Add some with its options.
        </p>
      )}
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
        key={`composer:room:${room.id}`}
        draftKey={`room:${room.id}`}
        placeholder={`Message ${room.name}. Use @ to ask a bot`}
        busy={busy}
        onSend={send}
        onStop={stop}
        sendWithCtrlEnter={settings.sendWithCtrlEnter}
        spellcheck={settings.spellcheck}
        mentions={members}
      />
      {menuAt && (
        <PopupMenu<MenuKey>
          label={room.name}
          items={[
            {
              key: "edit",
              label: "Name, bots and lead",
              icon: <path d="M10.5 3l2.5 2.5L6 12.5H3.5V10z" />,
            },
            {
              key: "delete",
              label: "Delete group chat",
              icon: <path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5M7 7v4M9 7v4" />,
              danger: true,
              startsGroup: true,
            },
          ]}
          at={menuAt}
          opener={menuButton}
          onSelect={(key) => {
            setMenuAt(undefined);
            if (key === "edit") setEditing(true);
            else setDeleting({ busy: false });
          }}
          onClose={(restore) => {
            setMenuAt(undefined);
            if (restore) menuButton.current?.focus();
          }}
        />
      )}
      {editing && (
        <RoomDialog
          bots={bots}
          room={room}
          onSave={async (form) => {
            await call("updateRoom", room.id, form);
            setEditing(false);
            onChanged();
          }}
          onClose={() => setEditing(false)}
        />
      )}
      {deleting && (
        <ConfirmDialog
          title={`Delete ${room.name}?`}
          text="Its chat is deleted. The bots and their own chats stay."
          confirmLabel="Delete"
          busyLabel="Deleting…"
          danger
          busy={deleting.busy}
          error={deleting.error}
          onConfirm={() => void confirmDelete()}
          onCancel={() => {
            setDeleting(undefined);
            menuButton.current?.focus();
          }}
        />
      )}
    </div>
  );
}
