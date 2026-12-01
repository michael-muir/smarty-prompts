// Who answers in a group chat (#37), and what a bot is told before its turn. Pure: the gateway runs the turns.
import type { TranscriptEntry } from "../types.ts";

/** At most this much of what a bot missed is put before its turn: the newest part. */
export const MAX_MISSED = 12_000;
/** Hand-offs one user message can lead to. */
export const MAX_HANDOFFS = 3;

interface Named {
  id: string;
  name: string;
}

/**
 * The room's bots named as @Name in `text`, in the order first named. Case doesn't matter, a name with spaces is
 * matched whole, and the longest name wins ("@Nova Prime" over "@Nova"). An @ that names no bot is plain text.
 */
export function mentions(text: string, bots: readonly Named[]): string[] {
  const byLength = [...bots].sort((a, b) => b.name.length - a.name.length);
  const found: string[] = [];
  const lower = text.toLowerCase();
  for (let i = lower.indexOf("@"); i >= 0; i = lower.indexOf("@", i + 1)) {
    // An @ inside a word (an email address) isn't a mention.
    if (i > 0 && /[\p{L}\p{N}_.]/u.test(lower[i - 1] ?? "")) continue;
    const rest = lower.slice(i + 1);
    const bot = byLength.find((b) => {
      const name = b.name.toLowerCase();
      return rest.startsWith(name) && !/[\p{L}\p{N}_]/u.test(rest[name.length] ?? "");
    });
    if (bot && !found.includes(bot.id)) found.push(bot.id);
  }
  return found;
}

/** Who answers a user message first: the bots it names, else the room's lead. */
export function firstTurns(text: string, room: { botIds: readonly string[]; leadId: string }, bots: readonly Named[]) {
  const named = mentions(
    text,
    bots.filter((b) => room.botIds.includes(b.id)),
  );
  return named.length > 0 ? named : [room.leadId];
}

/** One entry of the room's chat as a line for a bot, or undefined for what it needn't be told. */
function line(e: TranscriptEntry, names: ReadonlyMap<string, string>, self: string): string | undefined {
  if (e.hidden) return undefined;
  const b = e.body;
  if (b.kind === "user_message") return `User: ${b.text}`;
  if (b.kind === "notice") return `(${b.text})`;
  // Its own replies are in its session already.
  if (b.kind === "assistant_text" && e.speaker && e.speaker !== self) {
    return `${names.get(e.speaker) ?? "A bot that has left"}: ${b.text}`;
  }
  return undefined;
}

/**
 * What a bot reads before its turn: the room, who else is there, what was said since it last spoke (the newest
 * MAX_MISSED characters of it), and what it's asked to do now.
 */
export function roomPrompt(opts: {
  roomName: string;
  self: Named;
  others: readonly Named[];
  missed: readonly TranscriptEntry[];
  names: ReadonlyMap<string, string>;
  /** Why it's answering: the user's mention, the lead's turn, or another bot's hand-off. */
  ask: string;
}): string {
  const lines = opts.missed.map((e) => line(e, opts.names, opts.self.id)).filter((l): l is string => l !== undefined);
  let missed = lines.join("\n");
  if (missed.length > MAX_MISSED) {
    // Cut at a line's start, or failing that after a whole character: never half of one.
    const tail = missed.slice(-MAX_MISSED);
    const start = tail.indexOf("\n");
    missed = `(earlier messages left out)\n${start >= 0 ? tail.slice(start + 1) : `…${tail.replace(/^[\uDC00-\uDFFF]/, "")}`}`;
  }
  const others = opts.others.map((b) => b.name).join(", ");
  return [
    `[Group chat "${opts.roomName}" with the user and ${others || "no other bots"}.]`,
    missed ? `Since you last spoke:\n${missed}` : "Nothing new was said since you last spoke.",
    "",
    opts.ask,
  ].join("\n");
}
