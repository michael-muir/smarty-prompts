// Approval cards in bridged chats (#321, FR-MSG-6): each pending card of a bridged run is posted with buttons and an
// `approve N` / `deny N` line, and edited to show the result however it was answered. Button payloads are short
// random ids mapped here, server side, to the card; nothing about the card or the bot is in them. The mapping is
// saved to a file (#345), so a press or `approve N` after a gateway restart still finds its card.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { EntryBody, MessageRef, OutMessage, TranscriptEntry } from "../types.ts";
import type { Replier } from "./manager.ts";

export type ApprovalBody = Extract<EntryBody, { kind: "approval" }>;
type State = ApprovalBody["state"];

/** One card as a bridge shows it. */
export interface BridgeCard {
  bridgeId: string;
  chatId: string;
  botId: string;
  entryId: string;
  runId: string | undefined;
  /** The number people type: `approve 3`. Counts up per chat. */
  n: number;
  state: State;
  ref?: MessageRef;
  /** Its post shows the result: no buttons left. Until then an answer after a restart edits it again. */
  showsResult?: boolean;
  /** The opaque ids on its buttons. */
  payloads: { approve: string; deny: string };
  /** When it was posted (ms), to forget old cards. */
  at: number;
  /** The chat's replier while its run streams here; none for a card read back after a restart. */
  reply?: Replier;
  /** The card's posts, in order: the card, then its result. */
  posting: Promise<void>;
}

/** Where a bridged run's cards go. */
export interface CardPlace {
  bridgeId: string;
  chatId: string;
  botId: string;
  reply: Replier;
}

export interface CardsOptions {
  /** Where the cards are saved; none keeps them in memory only. */
  file?: string;
  now?: () => number;
}

/** Cards kept for answers after a restart or after the run ends: at most this many, for at most this long. */
export const MAX_SAVED_CARDS = 500;
export const CARD_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const RESULT: Record<Exclude<State, "pending">, string> = {
  approved: "Approved",
  denied: "Denied",
  expired: "No longer waiting",
};

/** A pending card as a message: what it wants to do, buttons, and the text answer. Pure. */
export function cardMessage(body: ApprovalBody, n: number, payloads: { approve: string; deny: string }): OutMessage {
  return {
    text: `**Approval ${n}:** ${body.summary} (${body.tool})\n\nReply \`approve ${n}\` or \`deny ${n}\`.`,
    buttons: [
      { label: "Approve", payload: payloads.approve, style: "primary" },
      { label: "Deny", payload: payloads.deny, style: "danger" },
    ],
  };
}

/** An answered card as a message, with no buttons left. Pure. */
export function resultMessage(body: ApprovalBody, n: number): OutMessage {
  const state = body.state === "pending" ? "expired" : body.state;
  const reason = body.reason ? `: ${body.reason}` : "";
  // A reason that ends a sentence itself ("The run was stopped.") gets no second full stop.
  const stop = /[.!?]$/.test(reason) ? "" : ".";
  return { text: `**Approval ${n}:** ${body.summary} (${body.tool})\n\n${RESULT[state]}${reason}${stop}`, buttons: [] };
}

/** The reply to an answer for a card that isn't waiting any more (#345). Pure. */
export function notWaiting(n: number, state: State | undefined): string {
  if (state === "approved") return `Approval ${n} was already approved.`;
  if (state === "denied") return `Approval ${n} was already denied.`;
  return `Approval ${n} is no longer waiting.`;
}

/** `approve 3`, `Deny 3 not now`: the card's number, the answer and any reason. Undefined for anything else. */
export function parseAnswer(text: string): { n: number; allow: boolean; reason: string } | undefined {
  const m = /^\s*(approve|deny)\s+#?(\d{1,6})\b[\s.:,-]*([\s\S]*)$/i.exec(text);
  if (!m?.[1] || !m[2]) return undefined;
  return { n: Number(m[2]), allow: m[1].toLowerCase() === "approve", reason: (m[3] ?? "").trim() };
}

const newPayload = () => `ap_${randomBytes(9).toString("base64url")}`;

/** A card as saved: everything but its live replier and posts. */
type Saved = Omit<BridgeCard, "reply" | "posting">;
const STATES: readonly string[] = ["pending", "approved", "denied", "expired"];

export class BridgeCards {
  private readonly file: string | undefined;
  private readonly now: () => number;
  private readonly byEntry = new Map<string, BridgeCard>();
  private readonly counters = new Map<string, number>();

  constructor(opts: CardsOptions = {}) {
    this.file = opts.file;
    this.now = opts.now ?? Date.now;
    this.load();
  }

  /** Hears one entry of a bridged run: posts a new pending card, or updates one that was answered. */
  seen(entry: TranscriptEntry, place: CardPlace): void {
    const body = entry.body;
    if (body.kind !== "approval") return;
    const card = this.byEntry.get(entry.id);
    if (!card) {
      // Answered before we heard of it: nothing to ask.
      if (body.state !== "pending") return;
      this.post(entry, body, place);
      return;
    }
    if (card.state !== "pending" || body.state === "pending") return;
    this.settle(card, body, place.reply);
  }

  /**
   * Records that a card isn't waiting any more, as its entry now says, and edits its post to show the result (or
   * posts it, where the app can't edit). `reply` posts into the card's chat when the card has no replier of its own:
   * one read back after a restart. Nothing is posted for a card already showing its result.
   */
  settle(card: BridgeCard, body: ApprovalBody, reply?: Replier): void {
    if (card.state === "pending") {
      card.state = body.state === "pending" ? "expired" : body.state;
      this.save();
    }
    const to = card.reply ?? reply;
    if (!to || card.showsResult) return;
    const result = resultMessage({ ...body, state: card.state }, card.n);
    card.posting = card.posting
      .then(async () => {
        if (card.showsResult) return;
        const ref = card.ref;
        if (ref && to.limits.canEdit) await to.edit(ref, result);
        else await to.send(result);
        card.showsResult = true;
        this.save();
      })
      .catch((err: unknown) => {
        console.warn("A bridged approval card couldn't be updated:", err instanceof Error ? err.message : err);
      });
  }

  /** The card and answer a button's payload stands for, answered or not; undefined for one we never made. */
  byButton(payload: string): { card: BridgeCard; allow: boolean } | undefined {
    for (const card of this.byEntry.values()) {
      if (card.payloads.approve === payload) return { card, allow: true };
      if (card.payloads.deny === payload) return { card, allow: false };
    }
    return undefined;
  }

  /** The card a chat calls `n`, answered or not: the newest, should a number come round again. */
  byNumber(bridgeId: string, chatId: string, n: number): BridgeCard | undefined {
    let found: BridgeCard | undefined;
    for (const c of this.byEntry.values()) {
      if (c.bridgeId === bridgeId && c.chatId === chatId && c.n === n && (!found || c.at >= found.at)) found = c;
    }
    return found;
  }

  /** The chat a run's cards were posted to on a bridge, from the saved cards (#372); undefined if it posted none. */
  chatOf(bridgeId: string, runId: string): string | undefined {
    for (const c of this.byEntry.values()) if (c.bridgeId === bridgeId && c.runId === runId) return c.chatId;
    return undefined;
  }

  /**
   * A run ended: its cards stop listening for its entries once their posts are done. They stay known, so a later
   * press or `approve N` is told the card isn't waiting, until they're old (CARD_TTL_MS) or too many.
   */
  async forgetRun(runId: string): Promise<void> {
    const cards = [...this.byEntry.values()].filter((c) => c.runId === runId);
    await Promise.all(cards.map((c) => c.posting));
    for (const c of cards) delete c.reply;
    this.save();
  }

  private post(entry: TranscriptEntry, body: ApprovalBody, place: CardPlace): void {
    const key = `${place.bridgeId}\n${place.chatId}`;
    const n = (this.counters.get(key) ?? 0) + 1;
    this.counters.set(key, n);
    const card: BridgeCard = {
      bridgeId: place.bridgeId,
      chatId: place.chatId,
      botId: place.botId,
      entryId: entry.id,
      runId: entry.runId,
      n,
      state: "pending",
      payloads: { approve: newPayload(), deny: newPayload() },
      at: this.now(),
      reply: place.reply,
      posting: Promise.resolve(),
    };
    this.byEntry.set(entry.id, card);
    this.save();
    card.posting = place.reply
      .send(cardMessage(body, n, card.payloads))
      .then((ref) => {
        card.ref = ref;
        // Saved again with its message, so the post can be edited after a restart.
        this.save();
      })
      .catch((err: unknown) => {
        console.warn("A bridged approval card couldn't be posted:", err instanceof Error ? err.message : err);
      });
  }

  /** Reads saved cards back; a missing file is a first start, a broken one is logged and set aside. */
  private load(): void {
    if (!this.file || !existsSync(this.file)) return;
    try {
      const saved = JSON.parse(readFileSync(this.file, "utf8")) as { cards?: unknown; counters?: unknown };
      for (const c of Array.isArray(saved.cards) ? saved.cards : []) {
        if (!isSaved(c)) continue;
        this.byEntry.set(c.entryId, { ...c, posting: Promise.resolve() });
      }
      const counters = saved.counters;
      if (typeof counters === "object" && counters !== null) {
        for (const [k, v] of Object.entries(counters)) if (typeof v === "number") this.counters.set(k, v);
      }
    } catch (err) {
      console.warn("Couldn't read the saved bridge approval cards:", err instanceof Error ? err.message : err);
    }
    this.prune();
  }

  /** Forgets cards older than CARD_TTL_MS and, past MAX_SAVED_CARDS, the oldest; pending ones of live runs stay. */
  private prune(): void {
    const old = this.now() - CARD_TTL_MS;
    for (const [id, c] of this.byEntry) if (c.at < old && !c.reply) this.byEntry.delete(id);
    const extra = this.byEntry.size - MAX_SAVED_CARDS;
    if (extra <= 0) return;
    const oldest = [...this.byEntry.values()]
      .filter((c) => !c.reply)
      .sort((a, b) => a.at - b.at)
      .slice(0, extra);
    for (const c of oldest) this.byEntry.delete(c.entryId);
  }

  private save(): void {
    this.prune();
    if (!this.file) return;
    const cards: Saved[] = [...this.byEntry.values()].map(({ reply: _r, posting: _p, ...saved }) => saved);
    try {
      const temp = `${this.file}.tmp`;
      writeFileSync(temp, JSON.stringify({ cards, counters: Object.fromEntries(this.counters) }));
      renameSync(temp, this.file);
    } catch (err) {
      // The cards still work until a restart; after one, their buttons answer "no longer waiting".
      console.warn("Couldn't save the bridge approval cards:", err instanceof Error ? err.message : err);
    }
  }
}

function isSaved(v: unknown): v is Saved {
  if (typeof v !== "object" || v === null) return false;
  const c = v as Record<string, unknown>;
  const p = c.payloads as Record<string, unknown> | undefined;
  return (
    typeof c.bridgeId === "string" &&
    typeof c.chatId === "string" &&
    typeof c.botId === "string" &&
    typeof c.entryId === "string" &&
    (c.runId === undefined || typeof c.runId === "string") &&
    typeof c.n === "number" &&
    typeof c.state === "string" &&
    STATES.includes(c.state) &&
    typeof c.at === "number" &&
    typeof p === "object" &&
    p !== null &&
    typeof p.approve === "string" &&
    typeof p.deny === "string"
  );
}
