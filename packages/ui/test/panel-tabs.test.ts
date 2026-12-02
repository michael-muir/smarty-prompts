// The bot panel's Activity and Library tabs (#263): tab keys, task lists, helpers, Library order, the viewer's frame.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { BotTask, LibraryItem, TranscriptEntry } from "../../contracts/src/index.ts";
import {
  absoluteLink,
  DONE_SHOWN,
  helpersFrom,
  pageSrcdoc,
  sortLibrary,
  splitTasks,
  tabForKey,
  VIEWER_CSP,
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

test("viewer: the page's frame gets a no-network CSP first, after any doctype", () => {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${VIEWER_CSP}">`;
  assert.match(VIEWER_CSP, /default-src 'none'/);
  assert.doesNotMatch(VIEWER_CSP, /connect-src|https?:/);
  assert.equal(pageSrcdoc("<h1>Hi</h1>"), `${meta}<h1>Hi</h1>`);
  assert.equal(pageSrcdoc("<!DOCTYPE html><h1>Hi</h1>"), `<!DOCTYPE html>${meta}<h1>Hi</h1>`);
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
