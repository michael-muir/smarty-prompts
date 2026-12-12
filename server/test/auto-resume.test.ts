// Start-up resume (#369): runs a restart cut off carry on by themselves, once, queued, after a notice; tool steps
// running at the crash are unknown and listed in the resume prompt.
import assert from "node:assert/strict";
import { test } from "node:test";
import { AUTO_RESUME_LIMIT, AUTO_RESUME_NOTICE, RESUME_PROMPT } from "../src/gateway.ts";
import { GatewaySettingsStore } from "../src/gateway-settings.ts";
import type { TranscriptEntry } from "../src/types.ts";
import { lastOf, RestartHarness, sendAndWait, until } from "./support/restart.ts";

const runBody = (e: TranscriptEntry | undefined) => (e?.body.kind === "run" ? e.body : undefined);
const resumedOf = (es: TranscriptEntry[], cutId: string) =>
  es.find((e) => e.body.kind === "run" && e.body.resumes === cutId);
const halfReply = (es: TranscriptEntry[]) => es.some((e) => e.body.kind === "assistant_text");

test("auto-resume: a run cut off mid-reply carries on by itself, once, after a notice", async () => {
  const h = new RestartHarness();
  try {
    const r1 = await h.start();
    await sendAndWait(r1, "/hang-text", halfReply, "the half reply");
    await h.crash();
    const r2 = await h.start();
    const cut = lastOf(r2.entries(), "run");
    assert.ok(cut);
    await r2.gateway.resumeLeftovers();
    const es = r2.entries();
    const resumed = resumedOf(es, cut.id);
    assert.equal(runBody(resumed)?.state, "finished");
    assert.equal(runBody(r2.store.get("nova", cut.id))?.autoResume, "tried");
    assert.equal(runBody(r2.store.get("nova", cut.id))?.resumed, true);
    const first = es.find((e) => e.runId === resumed?.id)?.body;
    assert.deepEqual(first, { kind: "notice", text: AUTO_RESUME_NOTICE });
    assert.ok(r2.provider.prompts.at(-1)?.startsWith(RESUME_PROMPT));
    // A second start finds nothing left to resume.
    await h.crash();
    const r3 = await h.start();
    await r3.gateway.resumeLeftovers();
    assert.equal(r3.provider.prompts.length, 0);
  } finally {
    await h.cleanup();
  }
});

test("auto-resume: a step running at the crash is unknown, listed in the resume prompt, and not run again", async () => {
  const h = new RestartHarness();
  try {
    const r1 = await h.start();
    await sendAndWait(r1, "/hang-tool", (es) => es.some((e) => e.body.kind === "status"), "the running step");
    await h.crash();
    const r2 = await h.start();
    const step = lastOf(r2.entries(), "status")?.body;
    assert.ok(step?.kind === "status" && step.state === "unknown");
    await r2.gateway.resumeLeftovers();
    const prompt = r2.provider.prompts.at(-1) ?? "";
    assert.match(prompt, /may or may not have taken effect/);
    assert.match(prompt, /- Bash: Running make deploy/);
    assert.match(prompt, /Check whether each one happened/);
    assert.equal(r2.entries().filter((e) => e.body.kind === "status").length, 1, "the step isn't run again");
  } finally {
    await h.cleanup();
  }
});

test("auto-resume: a resume cut off again isn't tried a second time; the manual Resume stays", async () => {
  const h = new RestartHarness();
  try {
    const r1 = await h.start();
    await sendAndWait(r1, "/hang-text", halfReply, "the half reply");
    await h.crash();
    const r2 = await h.start();
    const cut = lastOf(r2.entries(), "run");
    assert.ok(cut);
    r2.provider.hangEverything = true;
    void r2.gateway.resumeLeftovers();
    await until(r2, (es) => resumedOf(es, cut.id) !== undefined, "the resume");
    await h.crash();
    const r3 = await h.start();
    const again = resumedOf(r3.entries(), cut.id);
    assert.ok(again && runBody(again)?.cutOff, "the resume was cut off too");
    await r3.gateway.resumeLeftovers();
    assert.equal(r3.provider.prompts.length, 0, "nothing is tried again");
    const res = await r3.api(`/bots/nova/runs/${again.id}/resume`, { body: {} });
    assert.equal(res.status, 202, "the user can still resume it");
    await until(r3, (es) => runBody(resumedOf(es, again.id))?.state === "finished", "the manual resume");
  } finally {
    await h.cleanup();
  }
});

test("auto-resume: a run the user stopped isn't resumed", async () => {
  const h = new RestartHarness();
  try {
    const r1 = await h.start();
    await sendAndWait(r1, "/hang-text", halfReply, "the half reply");
    assert.equal((await r1.api("/bots/nova/interrupt", { body: {} })).status, 202);
    await until(r1, (es) => runBody(lastOf(es, "run"))?.state === "interrupted", "the stop");
    await h.crash();
    const r2 = await h.start();
    await r2.gateway.resumeLeftovers();
    assert.equal(r2.provider.prompts.length, 0);
  } finally {
    await h.cleanup();
  }
});

test("auto-resume: one run per bot at a time, at most three at once, every bot resumed", async () => {
  const ids = ["a", "b", "c", "d", "e"];
  const h = new RestartHarness(undefined, ids);
  try {
    const r1 = await h.start();
    for (const id of ids) await sendAndWait(r1, "/hang-text", halfReply, id, id);
    await h.crash();
    const r2 = await h.start();
    await r2.gateway.resumeLeftovers();
    assert.ok(r2.provider.maxRunning <= AUTO_RESUME_LIMIT, `${r2.provider.maxRunning} at once`);
    assert.ok(r2.provider.maxRunning > 1, "bots are resumed side by side");
    for (const id of ids) {
      assert.equal(r2.store.list(id).filter((e) => e.body.kind === "run" && e.body.resumes).length, 1, id);
    }
  } finally {
    await h.cleanup();
  }
});

test("gateway settings: resumeAfterRestart is on by default, can be turned off over HTTP, and is checked", async () => {
  const h = new RestartHarness();
  try {
    const r = await h.start();
    const store = new GatewaySettingsStore(h.dir);
    assert.deepEqual(store.get(), { resumeAfterRestart: true });
    assert.equal(store.update({ resumeAfterRestart: "no" }), "resumeAfterRestart must be true or false");
    assert.deepEqual(store.update({ resumeAfterRestart: false }), { resumeAfterRestart: false });
    assert.deepEqual(new GatewaySettingsStore(h.dir).get(), { resumeAfterRestart: false });
    assert.deepEqual(await (await r.api("/gateway/settings")).json(), { resumeAfterRestart: false });
    const put = await r.api("/gateway/settings", { method: "PUT", body: { resumeAfterRestart: true } });
    assert.deepEqual(await put.json(), { resumeAfterRestart: true });
    const bad = await r.api("/gateway/settings", { method: "PUT", body: { resumeAfterRestart: 1 } });
    assert.equal(bad.status, 400);
  } finally {
    await h.cleanup();
  }
});
