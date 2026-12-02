// What the bot tools (#131) tell a bot about the user's other bots: who they are, what they're doing, and a chat as
// plain text. Pure, so the gateway only gathers the facts.
import { modelLabel } from "../model-label.ts";
import type { Bot, TranscriptEntry } from "../types.ts";

export const DEFAULT_TURNS = 5;
export const MAX_TURNS = 20;
/** One entry's line, at most. */
export const MAX_LINE = 2_000;
/** A whole chat or reply, at most: the newest part is kept. */
export const MAX_TEXT = 12_000;

/** What a bot is doing, as the gateway knows it. */
export interface PeerState {
  running: boolean;
  /** The message its current run is answering. */
  workingOn?: string;
  /** How its last run ended, from its transcript. */
  lastRun?: "finished" | "interrupted" | "failed";
  /** When anything last happened in its chat (ms). */
  lastActive?: number;
}

/** A bot by id or by name, ignoring case, spaces at the ends and a leading "@". */
export function findBot(bots: readonly Bot[], ref: string): Bot | undefined {
  const r = ref.trim().replace(/^@/, "").toLowerCase();
  if (!r) return undefined;
  return bots.find((b) => b.id.toLowerCase() === r) ?? bots.find((b) => b.name.trim().toLowerCase() === r);
}

/** For a bot that isn't there: which ones are. */
export function unknownBot(ref: string, bots: readonly Bot[]): string {
  return `There's no bot called "${clip(ref, 60)}". The user's bots: ${bots.map((b) => b.name).join(", ")}.`;
}

/** The list_bots answer: every bot, the caller marked. */
export function statusList(
  bots: readonly Bot[],
  selfId: string,
  mainId: string | undefined,
  state: (bot: Bot) => PeerState,
  now: number,
): string {
  const lines = bots.map((bot) => {
    const s = state(bot);
    const who = [
      bot.id === selfId ? "you" : undefined,
      bot.id === mainId ? "the main bot" : undefined,
      bot.hidden ? "hidden from the sidebar" : undefined,
    ].filter(Boolean);
    const ai = bot.model ? `${bot.provider}, ${modelLabel(bot.model)}` : bot.provider;
    const doing = s.running
      ? s.workingOn
        ? `working on: "${clip(s.workingOn, 160)}"`
        : "working (carrying on with its last task)"
      : `idle${s.lastRun ? `; its last task ${LAST_RUN[s.lastRun]}` : ""}`;
    const active = s.lastActive !== undefined ? `; last active ${ago(s.lastActive, now)}` : "";
    return `- ${bot.name} (id "${bot.id}"; ${ai}${who.length ? `; ${who.join(", ")}` : ""}): ${doing}${active}`;
  });
  return [`The user's bots (${bots.length}):`, ...lines].join("\n");
}

const LAST_RUN = { finished: "finished", interrupted: "was stopped", failed: "failed" } as const;

/** What the gateway reads about a bot from its transcript: its latest run, the message that started it, the last change. */
export function stateFromTranscript(entries: readonly TranscriptEntry[], running: boolean): PeerState {
  const visible = entries.filter((e) => !e.hidden);
  let lastRun: PeerState["lastRun"];
  let runId: string | undefined;
  for (let i = visible.length - 1; i >= 0; i--) {
    const b = visible[i]?.body;
    if (b?.kind === "run") {
      runId = visible[i]?.runId ?? visible[i]?.id;
      if (b.state !== "running") lastRun = b.state;
      break;
    }
  }
  const asked = running && runId ? visible.find((e) => e.runId === runId && e.body.kind === "user_message") : undefined;
  const lastActive = visible.reduce<number | undefined>((t, e) => Math.max(t ?? 0, e.updatedAt), undefined);
  return {
    running,
    ...(asked?.body.kind === "user_message" ? { workingOn: asked.body.text } : {}),
    ...(lastRun ? { lastRun } : {}),
    ...(lastActive !== undefined ? { lastActive } : {}),
  };
}

/**
 * A bot's main chat as text: its latest `turns` turns (a turn starts at each message to it), oldest first. Card
 * answers aren't included; a secret card shows only the secret's name.
 */
export function chatText(name: string, entries: readonly TranscriptEntry[], turns: number): string {
  const main = entries.filter((e) => !e.hidden && e.threadId === undefined);
  const grouped: TranscriptEntry[][] = [];
  for (const e of main) {
    const last = grouped.at(-1);
    if (e.body.kind === "user_message" || !last) grouped.push([e]);
    else last.push(e);
  }
  const shown = grouped.slice(-turns);
  const lines = shown.flatMap((turn) => turn.flatMap((e) => line(name, e)));
  if (!lines.length) return `${name}'s chat is empty.`;
  const fewer = grouped.length > shown.length;
  const { text, cut } = keepEnd(lines);
  const note = fewer || cut ? " (earlier messages not shown)" : "";
  const head = `${name}'s chat, its latest ${shown.length === 1 ? "turn" : `${shown.length} turns`}${note}:`;
  return `${head}\n\n${text}`;
}

/** What a bot said in one run: its text, and its error if it failed. */
export function replyText(entries: readonly TranscriptEntry[], runId: string): string {
  const parts = entries
    .filter((e) => e.runId === runId && !e.hidden)
    .flatMap((e) =>
      e.body.kind === "assistant_text" && e.body.text.trim()
        ? [e.body.text.trim()]
        : e.body.kind === "error"
          ? [`[error: ${e.body.message}]`]
          : [],
    );
  if (!parts.length) return "(It didn't write a reply.)";
  return keepEnd(parts.map((p) => clip(p, MAX_TEXT, false))).text;
}

function line(name: string, e: TranscriptEntry): string[] {
  const b = e.body;
  switch (b.kind) {
    case "user_message":
      return [b.from ? `From ${b.from.name} (a bot): ${clip(b.text)}` : `User: ${clip(b.text)}`];
    case "assistant_text":
      return b.text.trim() ? [`${name}: ${clip(b.text)}`] : [];
    case "status":
      return [`[step: ${clip(b.label, 200)}${b.state === "failed" ? " (failed)" : ""}]`];
    case "approval":
      return [`[asked the user to approve: ${clip(b.summary, 200)} (${b.state === "pending" ? "waiting" : b.state})]`];
    case "choice":
      return [
        `[asked the user: ${clip(b.prompt, 300)} (${b.state === "answered" ? `answered "${clip(b.answer ?? "", 200)}"` : b.state === "pending" ? "waiting" : b.state})]`,
      ];
    case "card":
      return [
        b.card.kind === "secret"
          ? `[asked the user for the secret ${b.card.name} (${b.state === "pending" ? "waiting" : b.state})]`
          : `[showed a ${b.card.kind} card (${b.state === "pending" ? "waiting" : b.state})]`,
      ];
    case "error":
      return [`[error: ${clip(b.message, 500)}]`];
    case "notice":
      return [`[${clip(b.text, 300)}]`];
    case "run":
      return b.state === "running" ? ["(still working)"] : [];
    case "subagent_result":
      return [`[a helper ${b.state === "finished" ? "reported" : b.state}: ${clip(b.summary, 500)}]`];
  }
}

/** The lines, keeping the newest MAX_TEXT characters, whole lines only. */
function keepEnd(lines: readonly string[]): { text: string; cut: boolean } {
  const kept: string[] = [];
  let size = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i] ?? "";
    if (size + l.length + 1 > MAX_TEXT && kept.length) return { text: kept.reverse().join("\n"), cut: true };
    kept.push(l);
    size += l.length + 1;
  }
  return { text: kept.reverse().join("\n"), cut: false };
}

/** One line's worth, by code points so an emoji isn't cut in half. */
function clip(text: string, max = MAX_LINE, flatten = true): string {
  const s = flatten ? text.replace(/\s+/g, " ").trim() : text;
  const chars = Array.from(s);
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : s;
}

/** "just now", "5 min ago", "3 h ago", "2 days ago". */
export function ago(at: number, now: number): string {
  const min = Math.floor((now - at) / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.floor(h / 24);
  return d === 1 ? "1 day ago" : `${d} days ago`;
}
