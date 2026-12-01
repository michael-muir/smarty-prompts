// Group chats saved to <dataDir>/rooms.json (#37): each room's bots, its lead, and each bot's own session there.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ConversationSession, NewRoom, Room, RoomChange } from "../types.ts";

export const MAX_ROOM_NAME = 60;
export const MIN_ROOM_BOTS = 2;
export const MAX_ROOM_BOTS = 8;

/**
 * A room's chat in the transcript store. A bot's id can start with "room-" (a bot named Room Service), but bot ids
 * are at most 30 characters plus a short "-2" when taken, and this is 41 (a UUID after "room-"), so the two never meet.
 */
export const roomLog = (roomId: string) => `room-${roomId}`;

/** A change the store refuses, with a message for the user. */
export class RoomError extends Error {}

export class RoomStore {
  private readonly file: string;
  private readonly rooms = new Map<string, Room>();

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.file = join(dataDir, "rooms.json");
    if (existsSync(this.file)) {
      const saved = JSON.parse(readFileSync(this.file, "utf8")) as { rooms?: Room[] };
      for (const r of saved.rooms ?? []) this.rooms.set(r.id, r);
    }
  }

  list(): Room[] {
    return [...this.rooms.values()].sort((a, b) => a.createdAt - b.createdAt);
  }

  get(id: string): Room | undefined {
    return this.rooms.get(id);
  }

  /** `known`: the bots that exist now. */
  create(input: NewRoom, known: ReadonlySet<string>): Room {
    const name = checkName(input.name);
    const botIds = checkBots(input.botIds, known);
    const leadId = checkLead(input.leadId ?? botIds[0], botIds);
    const room: Room = { id: randomUUID(), name, botIds, leadId, createdAt: Date.now(), sessions: {}, seen: {} };
    this.rooms.set(room.id, room);
    this.save();
    return room;
  }

  update(id: string, change: RoomChange, known: ReadonlySet<string>): Room {
    const old = this.rooms.get(id);
    if (!old) throw new RoomError("That group chat doesn't exist any more.");
    const botIds = change.botIds === undefined ? old.botIds : checkBots(change.botIds, known);
    // A lead who left the room hands the lead to the first bot still in it.
    const wantLead = change.leadId ?? (botIds.includes(old.leadId) ? old.leadId : botIds[0]);
    const next: Room = {
      ...old,
      name: change.name === undefined ? old.name : checkName(change.name),
      botIds,
      leadId: checkLead(wantLead, botIds),
      // A bot that left forgets its place here: back later, it starts afresh.
      sessions: keep(old.sessions, botIds),
      seen: keep(old.seen, botIds),
    };
    this.rooms.set(id, next);
    this.save();
    return next;
  }

  remove(id: string): void {
    if (!this.rooms.delete(id)) throw new RoomError("That group chat doesn't exist any more.");
    this.save();
  }

  /** A deleted bot leaves every room; a lead that goes passes the lead on. A room may be left with one bot. */
  removeBot(botId: string): void {
    let changed = false;
    for (const r of this.rooms.values()) {
      if (!r.botIds.includes(botId)) continue;
      const botIds = r.botIds.filter((b) => b !== botId);
      this.rooms.set(r.id, {
        ...r,
        botIds,
        leadId: r.leadId === botId ? (botIds[0] ?? "") : r.leadId,
        sessions: keep(r.sessions, botIds),
        seen: keep(r.seen, botIds),
      });
      changed = true;
    }
    if (changed) this.save();
  }

  session(roomId: string, botId: string): ConversationSession {
    return this.rooms.get(roomId)?.sessions[botId] ?? {};
  }

  saveSession(roomId: string, botId: string, session: ConversationSession): void {
    const r = this.rooms.get(roomId);
    if (!r || !r.botIds.includes(botId)) return;
    this.rooms.set(roomId, { ...r, sessions: { ...r.sessions, [botId]: session } });
    this.save();
  }

  markSeen(roomId: string, botId: string, seq: number): void {
    const r = this.rooms.get(roomId);
    if (!r || !r.botIds.includes(botId) || (r.seen[botId] ?? -1) >= seq) return;
    this.rooms.set(roomId, { ...r, seen: { ...r.seen, [botId]: seq } });
    this.save();
  }

  private save(): void {
    const temp = `${this.file}.tmp`;
    writeFileSync(temp, JSON.stringify({ rooms: this.list() }, null, 2));
    renameSync(temp, this.file);
  }
}

function keep<T>(byBot: Record<string, T>, botIds: readonly string[]): Record<string, T> {
  return Object.fromEntries(Object.entries(byBot).filter(([id]) => botIds.includes(id)));
}

function checkName(name: unknown): string {
  const n = typeof name === "string" ? name.trim() : "";
  if (n === "") throw new RoomError("Give the group chat a name.");
  if (n.length > MAX_ROOM_NAME) throw new RoomError(`A name is ${MAX_ROOM_NAME} characters at most.`);
  return n;
}

function checkBots(botIds: unknown, known: ReadonlySet<string>): string[] {
  if (!Array.isArray(botIds) || botIds.some((b) => typeof b !== "string")) throw new RoomError("Pick the bots.");
  const ids = [...new Set(botIds as string[])];
  if (ids.length < MIN_ROOM_BOTS) throw new RoomError(`A group chat needs at least ${MIN_ROOM_BOTS} bots.`);
  if (ids.length > MAX_ROOM_BOTS) throw new RoomError(`A group chat has ${MAX_ROOM_BOTS} bots at most.`);
  const unknown = ids.find((b) => !known.has(b));
  if (unknown) throw new RoomError(`There's no bot ${unknown.slice(0, 40)}.`);
  return ids;
}

function checkLead(leadId: unknown, botIds: readonly string[]): string {
  if (typeof leadId !== "string" || !botIds.includes(leadId)) throw new RoomError("The lead must be one of its bots.");
  return leadId;
}
