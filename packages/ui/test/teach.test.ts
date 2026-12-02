// Tests for the Teach a task UI (#264): the review card's fields as a skill, and checking teachInfo answers.
import assert from "node:assert/strict";
import { test } from "node:test";
import { canSave, elapsed, reviewedDraft, stepsText } from "../src/teach/teach-state.ts";
import { isTeachInfo } from "../src/teach/use-teach.ts";

test("stepsText numbers the steps one a line, and reviewedDraft reads them back", () => {
  const steps = ["Open the Sales sheet", "Download it as PDF", "Email it to the team"];
  const text = stepsText(steps);
  assert.equal(text, "1. Open the Sales sheet\n2. Download it as PDF\n3. Email it to the team");
  assert.deepEqual(reviewedDraft({ name: " weekly ", description: " Sends it. ", steps: text }), {
    name: "weekly",
    description: "Sends it.",
    steps,
  });
});

test("reviewedDraft: edited steps keep their words, lose numbers and blank lines", () => {
  const d = reviewedDraft({
    name: "x",
    description: "y",
    steps: "1) Open it\n\n  2.   Check the 3 totals\nSend it\n10. Close 2.5 windows\n3.5 hours go in column D",
  });
  assert.deepEqual(d.steps, [
    "Open it",
    "Check the 3 totals",
    "Send it",
    "Close 2.5 windows",
    "3.5 hours go in column D",
  ]);
});

test("canSave needs a name, a description and a step", () => {
  assert.equal(canSave({ name: "a", description: "b", steps: "1. c" }), true);
  assert.equal(canSave({ name: " ", description: "b", steps: "c" }), false);
  assert.equal(canSave({ name: "a", description: "", steps: "c" }), false);
  assert.equal(canSave({ name: "a", description: "b", steps: "1.\n\n" }), false);
});

test("elapsed shows m:ss", () => {
  assert.equal(elapsed(0), "0:00");
  assert.equal(elapsed(7.9), "0:07");
  assert.equal(elapsed(750), "12:30");
  assert.equal(elapsed(-3), "0:00");
});

test("isTeachInfo accepts a model or a reason, nothing else", () => {
  assert.equal(isTeachInfo({ model: "llava" }), true);
  assert.equal(isTeachInfo({ model: null, reason: "Choose a model" }), true);
  assert.equal(isTeachInfo({ model: null }), false);
  assert.equal(isTeachInfo(undefined), false);
  assert.equal(isTeachInfo({ error: "Not found" }), false);
});
