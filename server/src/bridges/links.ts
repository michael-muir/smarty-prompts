// Which bots answer a chat message (FR-MSG-3): the chat's linked bot, or the visible bots it @mentions, as in group
// chats (#37). Pure: the manager acts on the answer.
import { mentions } from "../rooms/turns.ts";
import type { Bridge, BridgeLink } from "../types.ts";

export interface Named {
  id: string;
  name: string;
}

/** One bot to hand the message to, and the conversation it goes in. */
export interface Target {
  botId: string;
  /** A thread of the bot's main chat; none for the main conversation. */
  threadId?: string;
}

/**
 * A link's chat id that stands for every chat of the bridge without a link of its own (#384): an email address,
 * where each email thread is a chat. Each thread then gets its own link to a thread of the bot's chat.
 */
export const ANY_CHAT = "*";

export type Route = { kind: "unlinked" } | { kind: "bots"; link: BridgeLink; targets: Target[] };

/**
 * Who answers `text` sent in `chatId`. An unlinked chat answers nobody. In a linked chat the bots named as @Name
 * answer, in the order named, if `visible` (the bots the bridge's owner can see) has them; the linked bot answers
 * in the link's conversation, any other in its main one. No mention: the linked bot.
 */
export function route(bridge: Bridge, chatId: string, text: string, visible: readonly Named[]): Route {
  const link = bridge.links.find((l) => l.chatId === chatId) ?? bridge.links.find((l) => l.chatId === ANY_CHAT);
  if (!link) return { kind: "unlinked" };
  const named = mentions(text, visible);
  const ids = named.length > 0 ? named : [link.botId];
  const targets = ids.map((botId) =>
    botId === link.botId && link.threadId ? { botId, threadId: link.threadId } : { botId },
  );
  return { kind: "bots", link, targets };
}
