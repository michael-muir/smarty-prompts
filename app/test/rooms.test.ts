// Group chats in the app (issue 37): @ suggestions, the room dialog's rules, the room tile's label, rows that show
// who's speaking, and the checks main runs on room calls.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { PublicBot, PublicRoom, TranscriptEntry } from "../../server/src/types.ts";
import { buildRows } from "../src/renderer/src/chat/rows.ts";
import {
  applyMention,
  mentionQuery,
  roomLabel,
  roomProblems,
  suggestions,
  toggleBot,
} from "../src/renderer/src/rooms/room-view.ts";
import { checkCall, checkStreamOpen } from "../src/shared/ipc.ts";

const BOTS = [
  { id: "nova", name: "Nova" },
  { id: "nova-prime", name: "Nova Prime" },
  { id: "pip", name: "Pip" },
];

test("rooms: @ suggestions follow what's typed before the caret", () => {
  assert.deepEqual(mentionQuery("hi @no", 6), { start: 3, query: "no" });
  assert.deepEqual(mentionQuery("@", 1), { start: 0, query: "" });
  assert.equal(mentionQuery("mail pat@pip.org", 16), undefined, "an email address isn't a mention");
  assert.equal(mentionQuery("@nova\nnext", 10), undefined, "not across lines");
  assert.equal(mentionQuery("no at sign", 5), undefined);
  assert.deepEqual(
    suggestions(BOTS, "nO").map((b) => b.id),
    ["nova", "nova-prime"],
    "any case, shortest first",
  );
  assert.deepEqual(suggestions(BOTS, "pip"), [], "a name typed in full needs no suggestion");
  assert.deepEqual(applyMention("hi @no there", 3, 6, "Nova"), { text: "hi @Nova there", caret: 9 });
  assert.deepEqual(applyMention("@p", 0, 2, "Pip"), { text: "@Pip ", caret: 5 });
});

test("rooms: the dialog's rules, and the lead follows the bots chosen", () => {
  assert.deepEqual(roomProblems({ name: "", botIds: ["a"], leadId: "a" }), {
    name: "Give the group chat a name.",
    bots: "Pick at least 2 bots.",
  });
  assert.deepEqual(roomProblems({ name: "Trip", botIds: ["a", "b"], leadId: "a" }), {});
  let f = { name: "Trip", botIds: [] as string[], leadId: "" };
  f = toggleBot(f, "nova", true);
  assert.equal(f.leadId, "nova", "the first bot chosen leads");
  f = toggleBot(f, "pip", true);
  f = toggleBot(f, "nova", false);
  assert.deepEqual([f.botIds, f.leadId], [["pip"], "pip"], "a lead taken out hands over");
});

test("rooms: a tile says who's in the room and who's answering", () => {
  const bots = [
    { id: "nova", name: "Nova" },
    { id: "pip", name: "Pip" },
  ] as PublicBot[];
  const room: PublicRoom = {
    id: "r",
    name: "Trip",
    botIds: ["nova", "pip", "gone"],
    leadId: "nova",
    createdAt: 0,
    working: "pip",
    running: true,
  };
  assert.equal(roomLabel(room, bots), "Trip, group chat with Nova, Pip. Pip is answering");
});

test("rooms: rows group by speaker, name each bot when it starts, and offer only Copy", () => {
  const at = Date.UTC(2026, 11, 1, 10);
  const e = (seq: number, body: TranscriptEntry["body"], speaker?: string): TranscriptEntry => ({
    seq,
    updatedSeq: seq,
    id: `e${seq}`,
    botId: "room-x",
    body,
    createdAt: at + seq,
    updatedAt: at + seq,
    ...(speaker ? { speaker } : {}),
  });
  const entries = [
    e(1, { kind: "user_message", text: "Ideas?" }),
    e(2, { kind: "assistant_text", text: "Lisbon.", streaming: false }, "nova"),
    e(3, { kind: "assistant_text", text: "Or Sintra.", streaming: false }, "nova"),
    e(4, { kind: "assistant_text", text: "Porto.", streaming: false }, "pip"),
  ];
  const rows = buildRows(entries, new Date(at), "en-US", [], { room: true }).filter((r) => r.type === "entry");
  assert.deepEqual(
    rows.map((r) => (r.type === "entry" ? [r.entry.id, r.speaker ?? null, r.group] : [])),
    [
      ["e1", null, "single"],
      ["e2", "nova", "first"],
      ["e3", null, "last"],
      ["e4", "pip", "single"],
    ],
  );
  const actions = rows[1]?.type === "entry" ? rows[1].actions : undefined;
  assert.deepEqual(actions, { react: false, thread: false, copy: true, rollBack: false, rate: false });
  const plain = buildRows(entries, new Date(at), "en-US").filter((r) => r.type === "entry");
  assert.ok(
    plain.every((r) => r.type !== "entry" || r.speaker === undefined),
    "no speakers outside rooms",
  );
});

test("rooms: main checks room calls and room streams", () => {
  assert.equal(typeof checkCall("createRoom", [{ name: "Trip", botIds: ["a", "b"] }]), "object");
  assert.equal(typeof checkCall("createRoom", [{ name: "Trip", botIds: ["a", "b"], extra: 1 }]), "string");
  assert.equal(typeof checkCall("updateRoom", ["r1", { leadId: "a" }]), "object");
  assert.equal(typeof checkCall("sendRoomMessage", ["r1", "hi", "n1", ["widget"]]), "object");
  assert.equal(typeof checkCall("sendRoomMessage", ["r1", "hi", "n1", ["nope"]]), "string");
  assert.deepEqual(checkStreamOpen({ id: "s1", topic: "transcript", botId: "r1", since: -1, room: true }), {
    id: "s1",
    topic: "transcript",
    botId: "r1",
    since: -1,
    room: true,
  });
  assert.equal(checkStreamOpen({ id: "s1", topic: "transcript", botId: "r1", since: -1, room: "yes" }), undefined);
});
