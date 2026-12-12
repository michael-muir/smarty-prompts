// Orphaned cards (#370): an approval or choice a restart left without its run stays pending; answering it stores the
// answer and resumes the run with it. Start-up resume skips such runs; unanswered cards expire after 7 days.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ORPHAN_TTL_MS } from "../src/gateway.ts";
import type { TranscriptEntry } from "../src/types.ts";
import { lastOf, RestartHarness, type Running, sendAndWait, until } from "./support/restart.ts";

const runBody = (e: TranscriptEntry | undefined) => (e?.body.kind === "run" ? e.body : undefined);
const resumedOf = (es: TranscriptEntry[], cutId: string) =>
  es.find((e) => e.body.kind === "run" && e.body.resumes === cutId);
const finished = (r: Running, cutId: string) =>
  until(r, (es) => runBody(resumedOf(es, cutId))?.state === "finished", "the resumed run");

/** Crashes the gateway while its run waits on the card `prompt` asks for, and starts it again. */
async function orphan(h: RestartHarness, prompt: string, kind: "approval" | "choice"): Promise<Running> {
  const r1 = await h.start();
  await sendAndWait(r1, prompt, (es) => es.some((e) => e.body.kind === kind), `the ${kind} card`);
  await h.crash();
  return h.start();
}

test("orphaned: an approval left by a crash stays pending, and start-up resume leaves its run alone", async () => {
  const h = new RestartHarness();
  try {
    const r = await orphan(h, "/tool", "approval");
    const card = lastOf(r.entries(), "approval")?.body;
    assert.ok(card?.kind === "approval" && card.state === "pending" && card.orphaned === true);
    assert.equal(runBody(lastOf(r.entries(), "run"))?.cutOff, true);
    await r.gateway.resumeLeftovers();
    assert.equal(r.provider.prompts.length, 0, "the answer resumes it, not the start");
  } finally {
    await h.cleanup();
  }
});

test("orphaned: approving over HTTP stores the decision and resumes the run with it", async () => {
  const h = new RestartHarness();
  try {
    const r = await orphan(h, "/tool", "approval");
    const card = lastOf(r.entries(), "approval");
    const cut = lastOf(r.entries(), "run");
    assert.ok(card && cut);
    const res = await r.api(`/bots/nova/approvals/${card.id}`, { body: { allow: true } });
    assert.equal(res.status, 200);
    await finished(r, cut.id);
    const after = r.store.get("nova", card.id)?.body;
    assert.ok(after?.kind === "approval" && after.state === "approved");
    assert.match(r.provider.prompts.at(-1) ?? "", /You asked to run Bash: Running echo hello\. They approved it\./);
    // Answered once: a second answer finds nothing waiting.
    assert.equal((await r.api(`/bots/nova/approvals/${card.id}`, { body: { allow: true } })).status, 404);
  } finally {
    await h.cleanup();
  }
});

test("orphaned: a denial through the gateway (as a bridge or push answer) resumes with the reason", async () => {
  const h = new RestartHarness();
  try {
    const r = await orphan(h, "/tool", "approval");
    const card = lastOf(r.entries(), "approval");
    const cut = lastOf(r.entries(), "run");
    assert.ok(card && cut);
    assert.equal(r.gateway.answerApproval("nova", card.id, { allow: false, reason: "not today" }), true);
    await finished(r, cut.id);
    const after = r.store.get("nova", card.id)?.body;
    assert.ok(after?.kind === "approval" && after.state === "denied" && after.reason === "not today");
    assert.match(r.provider.prompts.at(-1) ?? "", /They said no: not today\. Don't run it\./);
  } finally {
    await h.cleanup();
  }
});

test("orphaned: answering a choice stores the answer and resumes with it", async () => {
  const h = new RestartHarness();
  try {
    const r = await orphan(h, "/choice", "choice");
    const card = lastOf(r.entries(), "choice");
    const cut = lastOf(r.entries(), "run");
    assert.ok(card && cut);
    assert.equal((await r.api(`/bots/nova/choices/${card.id}`, { body: { answer: "teal" } })).status, 200);
    await finished(r, cut.id);
    const after = r.store.get("nova", card.id)?.body;
    assert.ok(after?.kind === "choice" && after.state === "answered" && after.answer === "teal");
    assert.match(r.provider.prompts.at(-1) ?? "", /You asked: Pick a color\nThey answered: teal/);
    // An answer that doesn't fit is still refused.
    assert.equal(r.gateway.answerChoice("nova", card.id, ""), "not-pending");
  } finally {
    await h.cleanup();
  }
});

test("orphaned: a card whose run was superseded expires when answered", async () => {
  const h = new RestartHarness();
  try {
    const r = await orphan(h, "/tool", "approval");
    const card = lastOf(r.entries(), "approval");
    assert.ok(card);
    await sendAndWait(r, "hello", (es) => runBody(lastOf(es, "run"))?.state === "finished", "the new reply");
    assert.equal((await r.api(`/bots/nova/approvals/${card.id}`, { body: { allow: true } })).status, 404);
    const after = r.store.get("nova", card.id)?.body;
    assert.ok(after?.kind === "approval" && after.state === "expired");
  } finally {
    await h.cleanup();
  }
});

test("orphaned: a manual Resume expires the run's orphaned cards", async () => {
  const h = new RestartHarness();
  try {
    const r = await orphan(h, "/choice", "choice");
    const card = lastOf(r.entries(), "choice");
    const cut = lastOf(r.entries(), "run");
    assert.ok(card && cut);
    assert.equal((await r.api(`/bots/nova/runs/${cut.id}/resume`, { body: {} })).status, 202);
    await finished(r, cut.id);
    const after = r.store.get("nova", card.id)?.body;
    assert.ok(after?.kind === "choice" && after.state === "expired");
  } finally {
    await h.cleanup();
  }
});

test("orphaned: other card kinds still expire on start", async () => {
  const h = new RestartHarness();
  try {
    const r1 = await h.start();
    const res = await r1.api("/bots/nova/messages", { body: { text: "/widget", cardKinds: ["widget"] } });
    assert.equal(res.status, 202);
    await until(r1, (es) => es.some((e) => e.body.kind === "card"), "the widget card");
    await h.crash();
    const r2 = await h.start();
    const card = lastOf(r2.entries(), "card")?.body;
    assert.ok(card?.kind === "card" && card.state === "expired");
  } finally {
    await h.cleanup();
  }
});

test("orphaned: a card not answered in 7 days expires, and its run is left to the user", async () => {
  const h = new RestartHarness();
  try {
    const r = await orphan(h, "/tool", "approval");
    const card = lastOf(r.entries(), "approval");
    assert.ok(card);
    r.gateway.expireOrphans(ORPHAN_TTL_MS, card.createdAt + ORPHAN_TTL_MS - 1);
    const early = r.store.get("nova", card.id)?.body;
    assert.ok(early?.kind === "approval" && early.state === "pending", "not yet");
    r.gateway.expireOrphans(ORPHAN_TTL_MS, card.createdAt + ORPHAN_TTL_MS);
    const after = r.store.get("nova", card.id)?.body;
    assert.ok(after?.kind === "approval" && after.state === "expired" && after.orphaned === true);
    await r.gateway.resumeLeftovers();
    assert.equal(r.provider.prompts.length, 0);
    // Turned off (resumeAfterRestart false): main.ts expires them all at once.
    const r2h = new RestartHarness();
    try {
      const r2 = await orphan(r2h, "/choice", "choice");
      r2.gateway.expireOrphans(0);
      const choice = lastOf(r2.entries(), "choice")?.body;
      assert.ok(choice?.kind === "choice" && choice.state === "expired");
    } finally {
      await r2h.cleanup();
    }
  } finally {
    await h.cleanup();
  }
});
