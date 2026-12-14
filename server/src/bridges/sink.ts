// Hands routed bridge messages to the gateway (#318), which alone writes transcript entries, as the person who sent
// them (#319), with their files saved to the bot's inbox; then streams the run's reply back into the chat (#320)
// with its approval cards, answered by button or by `approve N` / `deny N` (#321), also after a restart (#345).
import { BotBusyError, BotNotFoundError, BotRuleError, type ResumedRun } from "../gateway.ts";
import type {
  ApprovalDecision,
  Bridge,
  BridgeFile,
  BridgeInput,
  BridgeSender,
  RunFile,
  TranscriptEntry,
} from "../types.ts";
import { BridgeError } from "./adapter.ts";
import { type ApprovalBody, type BridgeCard, BridgeCards, notWaiting, parseAnswer } from "./approvals.ts";
import { ANY_CHAT, type Named } from "./links.ts";
import type { BridgeSink, Delivery, Replier } from "./manager.ts";
import { safeFileName } from "./markup.ts";
import { senderOf } from "./people.ts";
import { MAX_FILE_BYTES, ReplyStream, type WorkspaceFile } from "./stream.ts";

export interface SinkDeps {
  /** The bots, for @mentions: hidden ones aren't named. */
  bots(): { id: string; name: string; hidden?: boolean }[];
  /** Whether a person (undefined: local mode) can see a bot. */
  seesBot(personId: string | undefined, botId: string): boolean;
  /** The gateway's sendMessage: resolves once the run has started, with its id and its end. */
  sendMessage(
    botId: string,
    text: string,
    threadId: string | undefined,
    authorId: string | undefined,
    extra: { files?: readonly RunFile[]; via?: BridgeSender },
  ): Promise<{ runId: string; done: Promise<void>; entryId?: string }>;
  /**
   * Links a chat to a thread of a bot's chat (#384). A message that came through a bridge-wide link (`ANY_CHAT`,
   * an email address) starts a thread at its own entry, and the rest of its chat (the email thread) goes there.
   */
  linkThread?(bridgeId: string, chatId: string, botId: string, threadId: string, chatName?: string): void;
  /** Hears a bot's transcript entries as they're written or changed; returns the unsubscribe function. */
  subscribe(botId: string, listener: (entry: TranscriptEntry) => void): () => void;
  /** A file in a bot's workspace by relative path, for replies that link to one. */
  workspaceFile?(botId: string, path: string): Promise<WorkspaceFile | undefined>;
  /** The floor under an app's edit interval; tests lower it. */
  minEditMs?: number;
  /**
   * Whether a person (undefined: local mode) may answer a card in a bot's run (#321, FR-TEAM-3): the person who
   * started the run, or the team's owner and admins on a shared bot. Default: anyone the bridge allows.
   */
  mayAnswer?(personId: string | undefined, botId: string, entryId: string): boolean;
  /** The gateway's answerApproval: false when the card isn't waiting any more. */
  answerApproval?(botId: string, entryId: string, decision: ApprovalDecision): boolean;
  /**
   * An approval card as the transcript has it now (#345): whether it still waits, and its result. Without it the
   * sink goes by what it heard from the run, which a restart loses.
   */
  approval?(botId: string, entryId: string): ApprovalBody | undefined;
  /** Where the cards' button ids and numbers are saved, so answers work after a restart (#345). */
  cardsFile?: string;
  now?: () => number;
}

export const NO_ACCESS = "You don't have access to that bot. Ask its owner to share it with you.";
/** Where a bridged message's files go in the bot's workspace. */
export const INBOX = "inbox";

/** Errors written for people: shown in the chat. Anything else is logged, and a short reply sent. */
const plain = (err: unknown): err is Error =>
  err instanceof BotBusyError || err instanceof BotNotFoundError || err instanceof BotRuleError;

const mb = (bytes: number) => `${Math.max(1, Math.floor(bytes / (1024 * 1024)))} MB`;

export function gatewaySink(d: SinkDeps): BridgeSink {
  const visibleBots = (bridge: Bridge): Named[] =>
    d
      .bots()
      .filter((b) => !b.hidden && d.seesBot(bridge.ownerId ?? undefined, b.id))
      .map((b) => ({ id: b.id, name: b.name }));
  const cards = new BridgeCards({
    ...(d.cardsFile ? { file: d.cardsFile } : {}),
    ...(d.now ? { now: d.now } : {}),
  });
  /** Answers a card for an allowed person, if they may answer that run; otherwise silently nothing (FR-MSG-6). */
  const answer = (personId: string | undefined, botId: string, entryId: string, decision: ApprovalDecision) => {
    if (!d.answerApproval) return false;
    if (d.mayAnswer && !d.mayAnswer(personId, botId, entryId)) return false;
    return d.answerApproval(botId, entryId, decision);
  };
  /**
   * A press or `approve N` for a known card. One that still waits is answered; one that doesn't (answered in the
   * app, or expired by a restart) says so in the chat, and its post loses its buttons (#345).
   */
  const respond = async (
    card: BridgeCard,
    decision: ApprovalDecision,
    personId: string | undefined,
    reply: Replier,
    how: string,
  ) => {
    const live = d.approval ? d.approval(card.botId, card.entryId) : undefined;
    const state = d.approval ? live?.state : card.state;
    if (state !== "pending") {
      await reply.send({ text: notWaiting(card.n, state) });
      if (live) cards.settle(card, live, reply);
      return;
    }
    if (!answer(personId, card.botId, card.entryId, decision)) {
      console.info(`Bridge ${card.bridgeId}: ${how} was refused (not theirs to answer, or no longer waiting).`);
    }
  };
  return {
    visibleBots,
    /**
     * A resumed run whose cut run's message came from this bridge (#372, FR-RUN-6): its reply and cards stream to
     * the chat the message came from, and the cut run's cards there show how they were answered (an orphaned card
     * answered from the chat resumes the run, #370). Synchronous up to the subscribe: the run writes right after.
     */
    resumed(bridge: Bridge, run: ResumedRun, replyTo: (chatId: string, replyThread?: string) => Replier | undefined) {
      const chatId = run.via.chatId ?? cards.chatOf(bridge.id, run.resumes);
      const reply = chatId === undefined ? undefined : replyTo(chatId, run.via.replyThread);
      if (chatId === undefined || !reply) return;
      const stream = new ReplyStream(reply, {
        ...(d.minEditMs !== undefined ? { minEditMs: d.minEditMs } : {}),
        ...(d.workspaceFile
          ? { workspaceFile: (p: string) => d.workspaceFile?.(run.botId, p) ?? Promise.resolve(undefined) }
          : {}),
      });
      const place = { bridgeId: bridge.id, chatId, botId: run.botId, reply };
      stream.watch((e) => cards.seen(e, place));
      stream.start(run.runId);
      const unsubscribe = d.subscribe(run.botId, (e) => {
        if (e.runId === run.resumes) cards.seen(e, place);
        else stream.take(e);
      });
      void run.done
        .then(async () => {
          unsubscribe();
          await stream.finish();
          await cards.forgetRun(run.runId);
        })
        .catch((err: unknown) => {
          console.error(`Bridge ${bridge.id} couldn't post a reply:`, err instanceof Error ? err.message : err);
        });
    },
    async input(bridge: Bridge, event: Exclude<BridgeInput, { kind: "message" }>, reply: Replier) {
      if (event.kind !== "button") return;
      const hit = cards.byButton(event.payload);
      // A foreign button, or one of a card forgotten long ago: never ours to answer.
      if (!hit || hit.card.bridgeId !== bridge.id || hit.card.chatId !== event.chatId) return;
      const decision: ApprovalDecision = hit.allow ? { allow: true } : { allow: false, reason: "" };
      await respond(hit.card, decision, senderOf(bridge, event.userId), reply, "a card press");
    },
    async message(x: Delivery) {
      // `approve 2` / `deny 2 reason` answers a card in this chat instead of starting a run (FR-MSG-6).
      const asked = parseAnswer(x.event.text);
      if (asked) {
        const card = cards.byNumber(x.bridge.id, x.event.chatId, asked.n);
        if (!card) {
          await x.reply.send({ text: `There's no approval ${asked.n} waiting here.` });
          return;
        }
        const decision: ApprovalDecision = asked.allow ? { allow: true } : { allow: false, reason: asked.reason };
        await respond(card, decision, x.authorId ?? x.bridge.ownerId ?? undefined, x.reply, "a text answer");
        return;
      }
      // The person who sent it (#319): their memory, vault and apps. They must see the bot themselves.
      const authorId = x.authorId ?? x.bridge.ownerId ?? undefined;
      const botId = x.target.botId;
      if (!d.seesBot(authorId, botId)) {
        await x.reply.send({ text: NO_ACCESS });
        return;
      }
      const files = await inboxFiles(x.event.files ?? [], x.reply);
      const text = [x.event.text.trim(), ...files.map((f) => `Attached: ${f.path}`)].filter(Boolean).join("\n\n");
      if (!text) return;
      const via: BridgeSender = {
        bridgeId: x.bridge.id,
        kind: x.bridge.kind,
        userId: x.event.userId,
        ...(x.event.userName ? { userName: x.event.userName } : {}),
        // Where a resumed run's reply goes after a restart (#372).
        chatId: x.event.chatId,
        ...(x.event.replyThread ? { replyThread: x.event.replyThread } : {}),
      };
      const stream = new ReplyStream(x.reply, {
        ...(d.minEditMs !== undefined ? { minEditMs: d.minEditMs } : {}),
        ...(d.workspaceFile
          ? { workspaceFile: (p: string) => d.workspaceFile?.(botId, p) ?? Promise.resolve(undefined) }
          : {}),
      });
      // Its approval cards show in the chat, with buttons and a text answer (#321).
      const place = { bridgeId: x.bridge.id, chatId: x.event.chatId, botId, reply: x.reply };
      stream.watch((e) => cards.seen(e, place));
      // Listen before the run starts: its first entries are written while it starts.
      const unsubscribe = d.subscribe(botId, (e) => stream.take(e));
      let run: { runId: string; done: Promise<void>; entryId?: string };
      try {
        run = await d.sendMessage(botId, text, x.target.threadId, authorId, { files, via });
      } catch (err) {
        unsubscribe();
        if (!plain(err)) {
          console.error(`Bridge ${x.bridge.id} couldn't start a run:`, err instanceof Error ? err.message : err);
        }
        await x.reply.send({ text: plain(err) ? err.message : "The bot couldn't take that message." });
        return;
      }
      stream.start(run.runId);
      if (x.link.chatId === ANY_CHAT && !x.link.threadId && botId === x.link.botId && run.entryId && d.linkThread) {
        try {
          d.linkThread(x.bridge.id, x.event.chatId, botId, run.entryId, x.event.chatName);
        } catch (err) {
          console.warn(
            `Bridge ${x.bridge.id} couldn't link a chat to its thread:`,
            err instanceof Error ? err.message : err,
          );
        }
      }
      // Accepted: the reply streams on while the chat's next message is handled.
      void run.done
        .catch((err: unknown) => {
          console.error(`A bridged run of ${botId} failed:`, err instanceof Error ? err.message : err);
        })
        .then(async () => {
          unsubscribe();
          await stream.finish();
          await cards.forgetRun(run.runId);
        })
        .catch((err: unknown) => {
          console.error(`Bridge ${x.bridge.id} couldn't post a reply:`, err instanceof Error ? err.message : err);
        });
    },
  };
}

/** A message's files, fetched into the bot's inbox (FR-MSG-4); each one too big or unreadable gets a reply. */
async function inboxFiles(files: readonly BridgeFile[], reply: Replier): Promise<RunFile[]> {
  const out: RunFile[] = [];
  const max = Math.min(MAX_FILE_BYTES, reply.limits.fileBytes);
  const used = new Set<string>();
  for (const f of files) {
    if (!reply.download || max <= 0) {
      await reply.send({ text: `This app can't pass files to the bot yet, so ${f.name} was left out.` });
      continue;
    }
    if (f.size > max) {
      await reply.send({ text: `${f.name} is too big. Files up to ${mb(max)} can be sent.` });
      continue;
    }
    try {
      const content = await reply.download(f);
      if (content.byteLength > max) {
        await reply.send({ text: `${f.name} is too big. Files up to ${mb(max)} can be sent.` });
        continue;
      }
      let name = safeFileName(f.name);
      for (let n = 2; used.has(name); n++) name = `${n}-${safeFileName(f.name)}`;
      used.add(name);
      out.push({ path: `${INBOX}/${name}`, content });
    } catch (err) {
      if (reply.signal.aborted) throw err;
      // Only our own errors are known to hold no token; a library's may quote a file URL that does.
      console.warn("Couldn't fetch a bridged file:", err instanceof BridgeError ? err.message : "the download failed");
      await reply.send({ text: `Couldn't fetch ${f.name}. Try sending it again.` });
    }
  }
  return out;
}
