// Restarts (#374): a real gateway on a temp data dir is crashed or quit at a scripted point of a `fake` run, started
// again on the same data, and its transcript checked.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { TranscriptEntry } from "../src/types.ts";
import { lastOf, RestartHarness, sendAndWait, until } from "./support/restart.ts";

const runBody = (e: TranscriptEntry | undefined) => (e?.body.kind === "run" ? e.body : undefined);

test("restart: a crash mid-reply leaves the run cut off and its text final", async () => {
  const h = new RestartHarness();
  try {
    const r1 = await h.start();
    await sendAndWait(r1, "/hang-text", (es) => es.some((e) => e.body.kind === "assistant_text"), "the half reply");
    await h.crash();
    const r2 = await h.start();
    const es = r2.entries();
    const run = runBody(lastOf(es, "run"));
    assert.equal(run?.state, "interrupted");
    assert.equal(run?.cutOff, true);
    const text = lastOf(es, "assistant_text")?.body;
    assert.ok(text?.kind === "assistant_text" && !text.streaming, "the half reply is final");
  } finally {
    await h.cleanup();
  }
});

test("restart: quitting mid-reply cuts the run off, and Resume carries on in a new run", async () => {
  const h = new RestartHarness();
  try {
    const r1 = await h.start();
    await sendAndWait(r1, "/hang-text", (es) => es.some((e) => e.body.kind === "assistant_text"), "the half reply");
    await h.quit();
    const r2 = await h.start();
    const cut = lastOf(r2.entries(), "run");
    assert.ok(cut && runBody(cut)?.cutOff);
    const res = await r2.api(`/bots/nova/runs/${cut.id}/resume`, { body: {} });
    assert.equal(res.status, 202);
    await until(r2, (es) => runBody(lastOf(es, "run"))?.state === "finished", "the resumed run");
    assert.equal(runBody(lastOf(r2.entries(), "run"))?.resumes, cut.id);
  } finally {
    await h.cleanup();
  }
});

test("restart: a crash mid-tool leaves no step running", async () => {
  const h = new RestartHarness();
  try {
    const r1 = await h.start();
    await sendAndWait(r1, "/hang-tool", (es) => es.some((e) => e.body.kind === "status"), "the running step");
    await h.crash();
    const r2 = await h.start();
    const step = lastOf(r2.entries(), "status")?.body;
    assert.ok(step?.kind === "status" && step.state !== "running");
  } finally {
    await h.cleanup();
  }
});

test("restart: a crash while waiting on an approval leaves no card waiting on a run that is gone", async () => {
  const h = new RestartHarness();
  try {
    const r1 = await h.start();
    await sendAndWait(r1, "/tool", (es) => es.some((e) => e.body.kind === "approval"), "the approval card");
    await h.crash();
    const r2 = await h.start();
    const run = runBody(lastOf(r2.entries(), "run"));
    assert.equal(run?.cutOff, true);
    assert.notEqual(r2.gateway.isRunning("nova"), true);
  } finally {
    await h.cleanup();
  }
});
