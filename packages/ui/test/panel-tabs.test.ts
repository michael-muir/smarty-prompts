// The bot panel's Activity and Library tabs (#263): tab keys, task lists, helpers, Library order, the viewer's frame.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { BotTask, LibraryItem, TranscriptEntry } from "../../contracts/src/index.ts";
import {
  absoluteLink,
  CHANGED_NOTE,
  DONE_SHOWN,
  helpersFrom,
  sharingState,
  sortLibrary,
  splitTasks,
  tabForKey,
  UNREACHABLE_NOTE,
  VIEWER_SANDBOX,
} from "../src/library/panel-state.ts";

test("panel tabs: arrows wrap, Home and End jump, other keys do nothing", () => {
  assert.equal(tabForKey("ArrowRight", "activity"), "library");
  assert.equal(tabForKey("ArrowRight", "library"), "activity");
  assert.equal(tabForKey("ArrowLeft", "activity"), "library");
  assert.equal(tabForKey("Home", "library"), "activity");
  assert.equal(tabForKey("End", "activity"), "library");
  assert.equal(tabForKey("Enter", "activity"), undefined);
});

const task = (id: string, state: BotTask["state"], createdAt: number, updatedAt = createdAt): BotTask => ({
  id,
  kind: "task",
  title: id,
  state,
  createdAt,
  updatedAt,
});

test("activity: open tasks in planned order, then the latest few done; cancelled ones aren't shown", () => {
  const { open, done } = splitTasks([
    task("b", "open", 2),
    task("a", "open", 1),
    task("x", "cancelled", 3),
    ...Array.from({ length: DONE_SHOWN + 2 }, (_, i) => task(`d${i}`, "done", 0, 10 + i)),
  ]);
  assert.deepEqual(
    open.map((t) => t.id),
    ["a", "b"],
  );
  assert.equal(done.length, DONE_SHOWN);
  assert.equal(done[0]?.id, `d${DONE_SHOWN + 1}`, "newest done first");
});

test("activity: helpers come from the chat's subagent results, newest first", () => {
  const entry = (id: string, body: TranscriptEntry["body"]): TranscriptEntry =>
    ({ id, seq: 0, botId: "nova", at: 0, body }) as unknown as TranscriptEntry;
  const helper = (id: string, goal: string) =>
    entry(id, { kind: "subagent_result", goal, tools: [], state: "finished", summary: "ok" });
  const rows = helpersFrom(
    [helper("1", "Old"), entry("2", { kind: "notice", text: "hi" }), helper("3", "New"), helper("4", "Newest")],
    2,
  );
  assert.deepEqual(
    rows.map((r) => r.goal),
    ["Newest", "New"],
  );
});

test("library: pinned first, then newest", () => {
  const item = (id: string, pinned: boolean, updatedAt: number): LibraryItem => ({
    id,
    kind: "page",
    title: id,
    path: `${id}.html`,
    pinned,
    updatedAt,
  });
  assert.deepEqual(
    sortLibrary([item("a", false, 3), item("b", true, 1), item("c", false, 5)]).map((i) => i.id),
    ["b", "c", "a"],
  );
});

test("viewer: the frame runs scripts in an opaque origin only", () => {
  assert.equal(VIEWER_SANDBOX, "allow-scripts");
  assert.doesNotMatch(VIEWER_SANDBOX, /same-origin|forms|popups|top-navigation/);
});

test("share link: a path becomes absolute on the gateway; a full URL stays", () => {
  assert.equal(
    absoluteLink("/api/v1/library/nova/1", "http://127.0.0.1:4100"),
    "http://127.0.0.1:4100/api/v1/library/nova/1",
  );
  assert.equal(
    absoluteLink("https://bots.example.com/api/v1/library/nova/1", "http://127.0.0.1:4100"),
    "https://bots.example.com/api/v1/library/nova/1",
  );
  assert.equal(absoluteLink("/api/v1/library/nova/1", undefined), "/api/v1/library/nova/1");
});

test("sharing (#274): switches follow the item, the network switch only for pages and apps, a note when unreachable", () => {
  const base: LibraryItem = { id: "1", kind: "app", title: "A", path: "a.html", pinned: false, updatedAt: 1 };
  assert.deepEqual(sharingState(base, true), { canUseNetwork: true, network: false, publicLink: false });
  const on = { ...base, network: { by: "me", at: 2 }, publicLink: { by: "me", at: 3 } };
  assert.deepEqual(sharingState(on, true), { canUseNetwork: true, network: true, publicLink: true });
  assert.equal(sharingState({ ...base, kind: "doc" }, true).canUseNetwork, false);
  assert.equal(sharingState({ ...base, kind: "page" }, true).canUseNetwork, true);
  assert.equal(sharingState(base, false).reachNote, UNREACHABLE_NOTE);
  assert.equal(sharingState(base, undefined).reachNote, undefined, "unknown yet: no warning");
  assert.equal(sharingState(base, true).changedNote, undefined);
  assert.equal(sharingState({ ...base, sharingReset: { reason: "changed", at: 4 } }, true).changedNote, CHANGED_NOTE);
});
