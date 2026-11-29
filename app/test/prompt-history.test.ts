// Prompt history (#121): Up and Down step through sent prompts, the draft comes back, and edits are kept.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  browse,
  browsingFor,
  historyFor,
  onEdge,
  remember,
  setBrowsing,
} from "../src/renderer/src/chat/prompt-history.ts";

const sent = ["first", "second", "third"];

test("prompt history: Up steps back through sent prompts", () => {
  const one = browse(sent, undefined, "half a draft", "up");
  assert.equal(one?.text, "third");
  const two = browse(sent, one?.state, "third", "up");
  assert.equal(two?.text, "second");
  const three = browse(sent, two?.state, "second", "up");
  assert.equal(three?.text, "first");
  assert.equal(browse(sent, three?.state, "first", "up"), undefined, "past the oldest, Up does nothing");
  assert.equal(browse([], undefined, "", "up"), undefined, "nothing sent yet");
});

test("prompt history: Down steps forward and puts the draft back", () => {
  const up1 = browse(sent, undefined, "half a draft", "up");
  const up2 = browse(sent, up1?.state, "third", "up");
  const down1 = browse(sent, up2?.state, "second", "down");
  assert.equal(down1?.text, "third");
  const down2 = browse(sent, down1?.state, "third", "down");
  assert.deepEqual(down2, { text: "half a draft", state: undefined }, "the draft comes back unchanged");
  assert.equal(browse(sent, undefined, "half a draft", "down"), undefined, "not browsing: Down is just Down");
});

test("prompt history: an edited entry ends browsing and is kept", () => {
  const up = browse(sent, undefined, "", "up");
  assert.equal(browse(sent, up?.state, "third, changed", "down"), undefined, "Down doesn't throw the edit away");
  const again = browse(sent, up?.state, "third, changed", "up");
  assert.equal(again?.text, "third", "Up starts again from the newest");
  assert.equal(again?.state?.saved, "third, changed", "and the edit is what Down brings back");
});

test("prompt history: Up on the first line, Down on the last, never over a selection", () => {
  const text = "line one\nline two";
  assert.equal(onEdge(text, 3, 3, "up", true), true);
  assert.equal(onEdge(text, 12, 12, "up", true), false, "Up on line two moves the caret up");
  assert.equal(onEdge(text, 12, 12, "down", false), true);
  assert.equal(onEdge(text, 3, 3, "down", true), false);
  assert.equal(onEdge(text, 0, 4, "up", true), false, "a selection is left to the arrows");
  assert.equal(onEdge("", 0, 0, "up", false), true);
});

test("prompt history: in a draft of its own, Up recalls only from the very start", () => {
  const wrapped = "a long prompt with no line breaks that wraps over several rows in the box";
  assert.equal(onEdge(wrapped, 60, 60, "up", false), false, "Up moves up a wrapped row");
  assert.equal(onEdge(wrapped, 0, 0, "up", false), true, "and at the start, the next Up recalls");
  assert.equal(onEdge(wrapped, 60, 60, "up", true), true, "a recalled prompt steps on, as in a terminal");
});

test("prompt history: where browsing got to outlives the composer", () => {
  const up = browse(sent, undefined, "draft", "up");
  setBrowsing("nova-thread", up?.state);
  const back = browse(sent, browsingFor("nova-thread"), "third", "down");
  assert.deepEqual(back, { text: "draft", state: undefined });
  setBrowsing("nova-thread", undefined);
  assert.equal(browsingFor("nova-thread"), undefined);
});

test("prompt history: repeats in a row are kept once, and the list is capped", () => {
  remember("nova", "hello");
  remember("nova", "hello");
  remember("nova", "again");
  remember("nova", "hello");
  assert.deepEqual(historyFor("nova"), ["hello", "again", "hello"]);
  assert.deepEqual(historyFor("rex"), [], "each chat has its own");
  for (let i = 0; i < 150; i++) remember("pip", `p${i}`);
  assert.equal(historyFor("pip").length, 100);
  assert.equal(historyFor("pip")[0], "p50", "the oldest go first");
});
