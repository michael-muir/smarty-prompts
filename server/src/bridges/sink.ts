// Hands routed bridge messages to the gateway (#318), which alone writes transcript entries, as the person who sent
// them (#319). Replies stream back in #320; until then a bot that can't take the message says why in the chat.
import { BotBusyError, BotNotFoundError, BotRuleError } from "../gateway.ts";
import type { Bridge } from "../types.ts";
import type { Named } from "./links.ts";
import type { BridgeSink, Delivery } from "./manager.ts";

export interface SinkDeps {
  /** The bots, for @mentions: hidden ones aren't named. */
  bots(): { id: string; name: string; hidden?: boolean }[];
  /** Whether a person (undefined: local mode) can see a bot. */
  seesBot(personId: string | undefined, botId: string): boolean;
  /** The gateway's sendMessage: resolves once the run has started. */
  sendMessage(
    botId: string,
    text: string,
    threadId: string | undefined,
    authorId: string | undefined,
  ): Promise<unknown>;
}

export const NO_ACCESS = "You don't have access to that bot. Ask its owner to share it with you.";

/** Errors written for people: shown in the chat. Anything else is logged, and a short reply sent. */
const plain = (err: unknown): err is Error =>
  err instanceof BotBusyError || err instanceof BotNotFoundError || err instanceof BotRuleError;

export function gatewaySink(d: SinkDeps): BridgeSink {
  const visibleBots = (bridge: Bridge): Named[] =>
    d
      .bots()
      .filter((b) => !b.hidden && d.seesBot(bridge.ownerId ?? undefined, b.id))
      .map((b) => ({ id: b.id, name: b.name }));
  return {
    visibleBots,
    async message(x: Delivery) {
      // The person who sent it (#319): their memory, vault and apps. They must see the bot themselves.
      const authorId = x.authorId ?? x.bridge.ownerId ?? undefined;
      if (!d.seesBot(authorId, x.target.botId)) {
        await x.reply.send({ text: NO_ACCESS });
        return;
      }
      try {
        await d.sendMessage(x.target.botId, x.event.text, x.target.threadId, authorId);
      } catch (err) {
        if (!plain(err)) {
          console.error(`Bridge ${x.bridge.id} couldn't start a run:`, err instanceof Error ? err.message : err);
        }
        const text = plain(err) ? err.message : "The bot couldn't take that message.";
        await x.reply.send({ text });
      }
    },
  };
}
