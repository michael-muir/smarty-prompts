// The group chat tool (#37): in a room, a bot hands the conversation to another bot there. The gateway's RoomAccess
// queues that bot's turn.
import type { HostedTool } from "../hosted-tools.ts";
import { MAX_HANDOFFS } from "./turns.ts";

const str = (v: unknown) => (typeof v === "string" && v.trim() !== "" ? v.trim() : undefined);
const clip = (v: unknown, max = 60) => {
  const s = String(v ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

export const ROOM_TOOLS: readonly HostedTool[] = [
  {
    name: "hand_off",
    description: () =>
      "In a group chat: ask another bot in the room to take a turn after yours, when it's better placed to answer " +
      `or to do part of the work. It answers in the room once you're done. At most ${MAX_HANDOFFS} hand-offs follow ` +
      "one message from the user.",
    params: {
      bot: { type: "string", description: "The bot's name, as in the room.", required: true },
      message: { type: "string", description: "What you ask it to do, as you'd say it in the room.", required: true },
    },
    summary: (i) => `Handing off to ${clip(i.bot)}`,
    offered: (a) => a.room !== undefined,
    call: async (args, a) => {
      if (!a.room) return { ok: false, text: "You're not in a group chat, so there's no one to hand off to." };
      const bot = str(args.bot);
      const message = str(args.message);
      if (!bot || !message) return { ok: false, text: "Invalid input: bot and message are required." };
      return a.room.handOff(bot, message);
    },
  },
];
