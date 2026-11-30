// Platform selection: each OS gets its own behavior; unknown systems get Linux's.
import assert from "node:assert/strict";
import { test } from "node:test";
import { frameOptions, platformFor } from "../src/main/platform/index.ts";

test("macOS keeps running with no windows; Windows and Linux quit", () => {
  assert.equal(platformFor("darwin").quitWhenAllWindowsClosed, false);
  assert.equal(platformFor("darwin").reopenOnActivate, true);
  assert.equal(platformFor("win32").quitWhenAllWindowsClosed, true);
  assert.equal(platformFor("linux").quitWhenAllWindowsClosed, true);
  assert.equal(platformFor("freebsd"), platformFor("linux"));
});

test("no menu bar shows in the window: hidden on Windows, auto-hidden on Linux; macOS keeps the system bar", () => {
  assert.equal(platformFor("win32").menuBar, "hidden");
  assert.equal(platformFor("linux").menuBar, "auto-hide");
  assert.equal(platformFor("darwin").menuBar, "system");
});

test("macOS has no title bar, with its buttons over the sidebar; Windows and Linux keep their frames", () => {
  assert.equal(platformFor("darwin").titleBar, "hidden-inset");
  assert.equal(platformFor("win32").titleBar, "default");
  assert.equal(platformFor("linux").titleBar, "default");
});

test("only macOS's window drops its title bar, with its buttons placed over the sidebar", () => {
  assert.deepEqual(frameOptions(platformFor("darwin")), {
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 22, y: 16 },
  });
  assert.deepEqual(frameOptions(platformFor("win32")), {});
  assert.deepEqual(frameOptions(platformFor("linux")), {});
});
