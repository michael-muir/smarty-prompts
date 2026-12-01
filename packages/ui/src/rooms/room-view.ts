// Group chats in the app (issue 37): @ suggestions while typing, the room dialog's rules, and what a room's tile says.
import type { PublicBot, PublicRoom } from "../../../../../server/src/types.ts";

/** The `@name` being typed just before the caret, if any: where its @ is and what follows it. */
export function mentionQuery(text: string, caret: number): { start: number; query: string } | undefined {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf("@");
  if (at < 0) return undefined;
  // An @ inside a word (an email address) doesn't start a mention.
  if (at > 0 && /[\p{L}\p{N}_.]/u.test(before[at - 1] ?? "")) return undefined;
  const query = before.slice(at + 1);
  // Names may have spaces, but a suggestion only follows a few words, and never a new line.
  if (query.includes("\n") || query.length > 40 || /\s\s/.test(query)) return undefined;
  return { start: at, query };
}

/** The room's bots whose names start with what's typed (any case), the closest first; none for an exact match. */
export function suggestions<T extends { name: string }>(bots: readonly T[], query: string): T[] {
  const q = query.toLowerCase();
  const found = bots.filter((b) => b.name.toLowerCase().startsWith(q));
  if (found.length === 1 && found[0]?.name.toLowerCase() === q) return [];
  return found.sort((a, b) => a.name.length - b.name.length).slice(0, 8);
}

/** The text with the typed `@query` replaced by `@Name `, and where the caret goes. */
export function applyMention(
  text: string,
  start: number,
  caret: number,
  name: string,
): { text: string; caret: number } {
  const inserted = `@${name} `;
  const rest = text.slice(caret).replace(/^ /, "");
  return { text: text.slice(0, start) + inserted + rest, caret: start + inserted.length };
}

/** The dialog's fields for a new room, or for changing one. */
export interface RoomForm {
  name: string;
  botIds: string[];
  leadId: string;
}

export const MIN_BOTS = 2;
export const MAX_BOTS = 8;

/** What's wrong with the form, if anything. */
export function roomProblems(f: RoomForm): { name?: string; bots?: string } {
  const out: { name?: string; bots?: string } = {};
  if (f.name.trim() === "") out.name = "Give the group chat a name.";
  if (f.botIds.length < MIN_BOTS) out.bots = `Pick at least ${MIN_BOTS} bots.`;
  else if (f.botIds.length > MAX_BOTS) out.bots = `Pick at most ${MAX_BOTS} bots.`;
  return out;
}

/** Ticks or unticks a bot; the lead follows: a lead who's left out hands over to the first bot still in. */
export function toggleBot(f: RoomForm, botId: string, on: boolean): RoomForm {
  const botIds = on ? [...f.botIds.filter((b) => b !== botId), botId] : f.botIds.filter((b) => b !== botId);
  const leadId = botIds.includes(f.leadId) ? f.leadId : (botIds[0] ?? "");
  return { ...f, botIds, leadId };
}

/** A room's bots that still exist, in the room's order. */
export const roomBots = (room: PublicRoom, bots: readonly PublicBot[]): PublicBot[] =>
  room.botIds.flatMap((id) => bots.filter((b) => b.id === id));

/** A room's tile label: its name, who's in it, and who's answering. */
export function roomLabel(room: PublicRoom, bots: readonly PublicBot[]): string {
  const members = roomBots(room, bots).map((b) => b.name);
  const working = room.working ? bots.find((b) => b.id === room.working)?.name : undefined;
  return `${room.name}, group chat with ${members.join(", ") || "no bots"}${working ? `. ${working} is answering` : ""}`;
}
