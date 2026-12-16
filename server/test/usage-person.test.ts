// Usage by person (#401): each run is the person's who sent the message before it; members see only their own.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { EntryBody, TranscriptEntry } from "../src/types.ts";
import { summarizeUsage, type UsageSummary } from "../src/usage.ts";
import { member, owner, withTeamGateway } from "./team-helpers.ts";

const NOW = new Date(2026, 11, 15, 12, 0);

function transcript(bodies: [string, EntryBody][]): TranscriptEntry[] {
  return bodies.map(([botId, body], i) => ({
    seq: i,
    updatedSeq: i,
    id: `e${i}`,
    botId,
    createdAt: NOW.getTime() - 1000 + i,
    updatedAt: NOW.getTime(),
    body,
  }));
}

const said = (authorId?: string): EntryBody => ({
  kind: "user_message",
  text: "hi",
  ...(authorId ? { authorId } : {}),
});
const ran = (inputTokens: number): EntryBody => ({
  kind: "run",
  provider: "fake",
  state: "finished",
  usage: { inputTokens, outputTokens: 0 },
});

test("usage by person: a run is its message's author's; unattributed runs are the owner's; none without a team", () => {
  const entries = transcript([
    ["nova", said("bo")],
    ["nova", ran(10)],
    ["nova", ran(5)], // a second run on the same message (a retry) is still Bo's
    ["pip", said()], // from before teams: the owner's
    ["pip", ran(100)],
    ["nova", said("mia")],
    ["nova", ran(1)],
  ]);
  const all = summarizeUsage(entries, { days: 7, now: NOW, ownerId: "mia" });
  assert.deepEqual(
    all.byPerson.map((p) => [p.personId, p.inputTokens, p.runs]),
    [
      ["mia", 101, 2],
      ["bo", 15, 2],
    ],
  );
  assert.equal(all.total.inputTokens, 116);

  const bo = summarizeUsage(entries, { days: 7, now: NOW, ownerId: "mia", onlyPerson: "bo" });
  assert.deepEqual(
    bo.byPerson.map((p) => p.personId),
    ["bo"],
  );
  assert.equal(bo.total.inputTokens, 15);
  assert.deepEqual(
    bo.bots.map((b) => b.botId),
    ["nova"],
  );

  assert.deepEqual(summarizeUsage(entries, { days: 7, now: NOW }).byPerson, []);
});

test("usage by person http: owners see everyone, members only themselves", async () => {
  await withTeamGateway(async ({ base, store }) => {
    const mia = await owner(base);
    const bo = await member(base, mia, "Bo");
    const shared = await fetch(`${base}/api/v1/bots/nova/sharing`, {
      method: "PUT",
      headers: mia.headers,
      body: JSON.stringify({ visibility: "team" }),
    });
    assert.equal(shared.status, 200);
    for (const [who, tokens] of [
      [bo.id, 20],
      [mia.id, 300],
    ] as const) {
      store.append("nova", said(who));
      store.append("nova", ran(tokens));
    }
    const usage = async (headers: Record<string, string>) =>
      (await (await fetch(`${base}/api/v1/usage`, { headers })).json()) as UsageSummary;

    const seenByMia = await usage(mia.headers);
    assert.deepEqual(
      seenByMia.byPerson.map((p) => [p.personId, p.inputTokens]),
      [
        [mia.id, 300],
        [bo.id, 20],
      ],
    );
    assert.equal(seenByMia.total.inputTokens, 320);

    const seenByBo = await usage(bo.headers);
    assert.deepEqual(
      seenByBo.byPerson.map((p) => [p.personId, p.inputTokens]),
      [[bo.id, 20]],
    );
    assert.equal(seenByBo.total.inputTokens, 20);
  });
});
