// Hands routed bridge messages to the gateway (#318), which alone writes transcript entries, as the person who sent
// them (#319), with their files saved to the bot's inbox; then streams the run's reply back into the chat (#320).
import { BotBusyError, BotNotFoundError, BotRuleError } from "../gateway.ts";
import type { Bridge, BridgeFile, BridgeSender, RunFile, TranscriptEntry } from "../types.ts";
import { BridgeError } from "./adapter.ts";
import type { Named } from "./links.ts";
import type { BridgeSink, Delivery, Replier } from "./manager.ts";
import { safeFileName } from "./markup.ts";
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
  ): Promise<{ runId: string; done: Promise<void> }>;
  /** Hears a bot's transcript entries as they're written or changed; returns the unsubscribe function. */
  subscribe(botId: string, listener: (entry: TranscriptEntry) => void): () => void;
  /** A file in a bot's workspace by relative path, for replies that link to one. */
  workspaceFile?(botId: string, path: string): Promise<WorkspaceFile | undefined>;
  /** The floor under an app's edit interval; tests lower it. */
  minEditMs?: number;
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
  return {
    visibleBots,
    async message(x: Delivery) {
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
      };
      const stream = new ReplyStream(x.reply, {
        ...(d.minEditMs !== undefined ? { minEditMs: d.minEditMs } : {}),
        ...(d.workspaceFile
          ? { workspaceFile: (p: string) => d.workspaceFile?.(botId, p) ?? Promise.resolve(undefined) }
          : {}),
      });
      // Listen before the run starts: its first entries are written while it starts.
      const unsubscribe = d.subscribe(botId, (e) => stream.take(e));
      let run: { runId: string; done: Promise<void> };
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
      // Accepted: the reply streams on while the chat's next message is handled.
      void run.done
        .catch((err: unknown) => {
          console.error(`A bridged run of ${botId} failed:`, err instanceof Error ? err.message : err);
        })
        .then(() => {
          unsubscribe();
          return stream.finish();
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
