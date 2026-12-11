// Approval cards in bridged chats (#321, FR-MSG-6): each pending card of a bridged run is posted with buttons and an
// `approve N` / `deny N` line, and edited to show the result however it was answered. Button payloads are short
// random ids mapped here, server side, to the card; nothing about the card or the bot is in them.
import { randomBytes } from "node:crypto";
import type { EntryBody, MessageRef, OutMessage, TranscriptEntry } from "../types.ts";
import type { Replier } from "./manager.ts";

type ApprovalBody = Extract<EntryBody, { kind: "approval" }>;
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
  reply: Replier;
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
  return { text: `**Approval ${n}:** ${body.summary} (${body.tool})\n\n${RESULT[state]}${reason}.`, buttons: [] };
}

/** `approve 3`, `Deny 3 not now`: the card's number, the answer and any reason. Undefined for anything else. */
export function parseAnswer(text: string): { n: number; allow: boolean; reason: string } | undefined {
  const m = /^\s*(approve|deny)\s+#?(\d{1,6})\b[\s.:,-]*([\s\S]*)$/i.exec(text);
  if (!m?.[1] || !m[2]) return undefined;
  return { n: Number(m[2]), allow: m[1].toLowerCase() === "approve", reason: (m[3] ?? "").trim() };
}

const newPayload = () => `ap_${randomBytes(9).toString("base64url")}`;

export class BridgeCards {
  private readonly byEntry = new Map<string, BridgeCard>();
  private readonly byPayload = new Map<string, { card: BridgeCard; allow: boolean }>();
  private readonly counters = new Map<string, number>();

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
    card.state = body.state;
    this.dropPayloads(card);
    const result = resultMessage(body, card.n);
    card.posting = card.posting
      .then(() => {
        const ref = card.ref;
        return ref && card.reply.limits.canEdit ? card.reply.edit(ref, result) : card.reply.send(result).then(() => {});
      })
      .catch((err: unknown) => {
        console.warn("A bridged approval card couldn't be updated:", err instanceof Error ? err.message : err);
      });
  }

  /** The card and answer a button's payload stands for; undefined once the card is answered or forgotten. */
  byButton(payload: string): { card: BridgeCard; allow: boolean } | undefined {
    return this.byPayload.get(payload);
  }

  /** The pending card a chat calls `n`. */
  byNumber(bridgeId: string, chatId: string, n: number): BridgeCard | undefined {
    for (const c of this.byEntry.values()) {
      if (c.bridgeId === bridgeId && c.chatId === chatId && c.n === n && c.state === "pending") return c;
    }
    return undefined;
  }

  /** Forgets a run's cards once their posts are done. */
  async forgetRun(runId: string): Promise<void> {
    const cards = [...this.byEntry.values()].filter((c) => c.runId === runId);
    await Promise.all(cards.map((c) => c.posting));
    for (const c of cards) {
      this.dropPayloads(c);
      this.byEntry.delete(c.entryId);
    }
  }

  private post(entry: TranscriptEntry, body: ApprovalBody, place: CardPlace): void {
    const key = `${place.bridgeId}\n${place.chatId}`;
    const n = (this.counters.get(key) ?? 0) + 1;
    this.counters.set(key, n);
    const payloads = { approve: newPayload(), deny: newPayload() };
    const card: BridgeCard = {
      ...place,
      entryId: entry.id,
      runId: entry.runId,
      n,
      state: "pending",
      posting: Promise.resolve(),
    };
    this.byEntry.set(entry.id, card);
    this.byPayload.set(payloads.approve, { card, allow: true });
    this.byPayload.set(payloads.deny, { card, allow: false });
    card.posting = place.reply
      .send(cardMessage(body, n, payloads))
      .then((ref) => {
        card.ref = ref;
      })
      .catch((err: unknown) => {
        console.warn("A bridged approval card couldn't be posted:", err instanceof Error ? err.message : err);
      });
  }

  private dropPayloads(card: BridgeCard): void {
    for (const [p, v] of this.byPayload) if (v.card === card) this.byPayload.delete(p);
  }
}
