// The startup step logger (#403): one line per step with the time since startup began.
import assert from "node:assert/strict";
import { test } from "node:test";
import { startupLine, startupTimer } from "../src/startup-timer.ts";

test("startup timer: each step logs the whole milliseconds since the origin", () => {
  const times = [1250.4, 1250.6, 4000];
  const lines: string[] = [];
  const timer = startupTimer({ now: () => times.shift() ?? 0, origin: 1000, log: (line) => lines.push(line) });
  timer.step("whenReady");
  timer.step("window created");
  timer.step("gateway healthy");
  assert.deepEqual(lines, [
    "[startup] whenReady 250",
    "[startup] window created 251",
    "[startup] gateway healthy 3000",
  ]);
});

test("startup timer: a line never shows a negative time", () => {
  assert.equal(startupLine("listen", -3), "[startup] listen 0");
});
