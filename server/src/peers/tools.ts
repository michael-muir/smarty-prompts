// The bot tools (#131): a bot checks on the user's other bots, reads their chats and messages them, as the reference
// app's get_agent_status, read_agent_transcript and send_to_agent do. The gateway's PeerAccess does the work.
import type { HostedTool } from "../hosted-tools.ts";
import { DEFAULT_TURNS, MAX_TURNS } from "./text.ts";

const str = (v: unknown) => (typeof v === "string" && v.trim() !== "" ? v.trim() : undefined);
const clip = (v: unknown, max = 60) => {
  const s = String(v ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};
const NONE = "The other bots aren't available in this run.";

export const PEER_TOOLS: readonly HostedTool[] = [
  {
    name: "list_bots",
    description: () =>
      "List the user's bots (you're one of them): each one's name, id, AI, whether it's working and on what, how its " +
      "last task ended and when it was last active. Use it when the user asks about another bot, before reading its " +
      "chat or messaging it.",
    params: {},
    summary: () => "Checking your bots",
    offered: (a) => a.peers !== undefined,
    call: async (_args, a) => (a.peers ? { ok: true, text: a.peers.list() } : { ok: false, text: NONE }),
  },
  {
    name: "read_bot_chat",
    description: () =>
      "Read another of the user's bots' latest chat turns: what it was asked, what it did and said, and anything it's " +
      "waiting on the user for. Use it to tell the user what that bot is doing or has done.",
    params: {
      bot: { type: "string", description: "The bot's name or id (from list_bots).", required: true },
      turns: {
        type: "integer",
        description: `How many of its latest turns to read (default ${DEFAULT_TURNS}).`,
        minimum: 1,
        maximum: MAX_TURNS,
      },
    },
    summary: (i) => `Reading ${clip(i.bot)}'s chat`,
    offered: (a) => a.peers !== undefined,
    call: async (args, a) => {
      if (!a.peers) return { ok: false, text: NONE };
      const bot = str(args.bot);
      if (!bot) return { ok: false, text: "Invalid input: bot is required." };
      const t = args.turns;
      if (t !== undefined && (typeof t !== "number" || !Number.isInteger(t) || t < 1 || t > MAX_TURNS)) {
        return { ok: false, text: `Invalid input: turns must be a whole number from 1 to ${MAX_TURNS}.` };
      }
      return a.peers.read(bot, typeof t === "number" ? t : DEFAULT_TURNS);
    },
  },
  {
    name: "message_bot",
    description: () =>
      "Send a message to another of the user's bots. It shows in that bot's chat as from you, and the bot starts " +
      "working on it. With wait (the default) you get its reply when it's done, or a note if it takes over 5 " +
      "minutes. A bot that's busy isn't interrupted: try later or read its chat. Only message a bot when the user " +
      "asks you to, or to ask it something the user wants to know.",
    params: {
      bot: { type: "string", description: "The bot's name or id (from list_bots).", required: true },
      message: { type: "string", description: "What to say to it.", required: true },
      wait: { type: "boolean", description: "Wait for its reply (default true)." },
    },
    summary: (i) => `Messaging ${clip(i.bot)}`,
    offered: (a) => a.peers !== undefined,
    call: async (args, a, signal) => {
      if (!a.peers) return { ok: false, text: NONE };
      const bot = str(args.bot);
      const message = str(args.message);
      if (!bot || !message) return { ok: false, text: "Invalid input: bot and message are required." };
      if (args.wait !== undefined && typeof args.wait !== "boolean") {
        return { ok: false, text: "Invalid input: wait must be true or false." };
      }
      try {
        return await a.peers.message(bot, message, { wait: args.wait !== false, signal });
      } catch (err) {
        console.error("message_bot failed", err);
        return { ok: false, text: `Error: ${err instanceof Error ? err.message : String(err)}` };
      }
    },
  },
];
