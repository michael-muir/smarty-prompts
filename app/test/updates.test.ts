// Update status (#134): what the Updates page and the sidebar say, and how the controller turns the updater's
// events and the user's presses into statuses.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  restartWarning,
  sidebarUpdate,
  type UpdateStatus,
  updateButton,
  updatePill,
  updateText,
} from "../../packages/contracts/src/updates.ts";
import { UpdateController, type UpdateDeps } from "../src/main/update-controller.ts";
import { installArgs, offReason } from "../src/main/update-plan.ts";

test("updates: Windows runs the installer with its progress window, elsewhere it stays silent; both reopen (#403)", () => {
  assert.deepEqual(installArgs("win32"), { silent: false, runAfter: true });
  assert.deepEqual(installArgs("linux"), { silent: true, runAfter: true });
  assert.deepEqual(installArgs("darwin"), { silent: true, runAfter: true });
});

const MIN = 60_000;

test("updates: the status line, button and sidebar label for each state", () => {
  const now = 100 * MIN;
  const cases: [UpdateStatus, string, string | undefined, ReturnType<typeof sidebarUpdate>][] = [
    [{ state: "off", why: "dev" }, "Updates are off in development builds.", undefined, undefined],
    [
      { state: "off", why: "package" },
      "Your system's package manager keeps this app up to date.",
      undefined,
      undefined,
    ],
    [{ state: "off", why: "disabled" }, "Updates are turned off on this computer.", undefined, undefined],
    [{ state: "idle" }, "Not checked yet.", "check", undefined],
    [{ state: "checking" }, "Checking for updates…", undefined, undefined],
    [{ state: "current", checkedAt: now - 5 * MIN }, "You're up to date (checked 5 min ago).", "check", undefined],
    [
      { state: "downloading", version: "0.2.0", percent: 41.7 },
      "Downloading version 0.2.0 (41%)…",
      undefined,
      { label: "Downloading update 0.2.0: 41%", percent: 41 },
    ],
    [
      { state: "ready", version: "0.2.0" },
      "Version 0.2.0 is ready. Restart to install it.",
      "restart",
      { label: "Update ready: version 0.2.0" },
    ],
    [
      { state: "available", version: "0.2.0", url: "https://github.com/x" },
      "Version 0.2.0 is out.",
      "download",
      { label: "New version out: 0.2.0" },
    ],
    [
      { state: "failed", checkedAt: now },
      "Couldn't check for updates (just now). Try again later.",
      "check",
      undefined,
    ],
  ];
  for (const [status, text, button, sidebar] of cases) {
    assert.equal(updateText(status, now), text, status.state);
    assert.equal(updateButton(status), button, status.state);
    assert.deepEqual(sidebarUpdate(status), sidebar, status.state);
  }
  assert.equal(
    updateText({ state: "downloading", version: "1", percent: Number.NaN }, now),
    "Downloading version 1 (0%)…",
  );
  assert.equal(
    updateText({ state: "current", checkedAt: now - 3 * 60 * MIN }, now),
    "You're up to date (checked 3 h ago).",
  );
});

test("updates: why updates are off", () => {
  assert.equal(offReason(false, {}), "dev");
  assert.equal(offReason(true, { SMARTY_NO_UPDATES: "1" }), "disabled");
  assert.equal(offReason(true, {}), "package");
});

function harness(initial: UpdateStatus = { state: "idle" }) {
  const statuses: UpdateStatus[] = [];
  const ready: string[] = [];
  const installed: UpdateStatus[] = [];
  const timers: { fn: () => void; stopped: boolean }[] = [];
  let checks = 0;
  let fail: unknown;
  const deps: UpdateDeps = {
    check: async () => {
      checks += 1;
      if (fail) throw fail;
    },
    install: (s) => installed.push(s),
    onStatus: (s) => statuses.push(s),
    onReady: (v) => ready.push(v),
    every: (_ms, fn) => {
      const t = { fn, stopped: false };
      timers.push(t);
      return () => {
        t.stopped = true;
      };
    },
    now: () => 42,
    warn: () => {},
  };
  const c = new UpdateController(deps, initial, 1000);
  return {
    c,
    statuses,
    ready,
    installed,
    timers,
    checks: () => checks,
    failWith: (e: unknown) => {
      fail = e;
    },
  };
}

test("updates: a check that finds an update downloads it, then it's ready and announced once", async () => {
  const h = harness();
  await h.c.check();
  h.c.event({ kind: "checking" });
  h.c.event({ kind: "found", version: "0.2.0" });
  h.c.event({ kind: "progress", percent: 50 });
  h.c.event({ kind: "downloaded", version: "0.2.0" });
  h.c.event({ kind: "downloaded", version: "0.2.0" });
  assert.deepEqual(h.statuses, [
    { state: "checking" },
    { state: "checking" },
    { state: "downloading", version: "0.2.0", percent: 0 },
    { state: "downloading", version: "0.2.0", percent: 50 },
    { state: "ready", version: "0.2.0" },
    { state: "ready", version: "0.2.0" },
  ]);
  assert.deepEqual(h.ready, ["0.2.0"]);
  // Ready: no more checks, and a later failure doesn't undo it.
  await h.c.check();
  assert.equal(h.checks(), 1);
  h.c.event({ kind: "error", error: new Error("offline") });
  h.c.event({ kind: "none" });
  assert.deepEqual(h.c.status, { state: "ready", version: "0.2.0" });
  h.c.install();
  assert.deepEqual(h.installed, [{ state: "ready", version: "0.2.0" }]);
});

test("updates: Check for Updates shows the result; a second press while checking does nothing", async () => {
  const h = harness();
  const first = h.c.check();
  await h.c.check();
  await first;
  assert.equal(h.checks(), 1);
  h.c.event({ kind: "none" });
  assert.deepEqual(h.c.status, { state: "current", checkedAt: 42 });
  h.failWith(new Error("offline"));
  await h.c.check();
  assert.deepEqual(h.c.status, { state: "failed", checkedAt: 42 });
  // Nothing to install while current or failed.
  h.c.install();
  assert.deepEqual(h.installed, []);
});

test("updates: macOS's newer release is available, and Download opens it", () => {
  const h = harness();
  h.c.event({ kind: "out", version: "0.2.0", url: "https://github.com/r" });
  h.c.install();
  assert.deepEqual(h.installed, [{ state: "available", version: "0.2.0", url: "https://github.com/r" }]);
});

test("updates: automatic updates check at once and on the timer; off checks only when asked", async () => {
  const h = harness();
  h.c.setAuto(true);
  assert.equal(h.checks(), 1, "checked at start");
  assert.equal(h.timers.length, 1);
  h.c.event({ kind: "none" });
  h.timers[0]?.fn();
  assert.equal(h.checks(), 2, "checked on the timer");
  h.c.setAuto(true);
  assert.equal(h.timers.length, 1, "turning it on again doesn't add a timer");
  h.c.setAuto(false);
  assert.equal(h.timers[0]?.stopped, true);

  const off = harness();
  off.c.setAuto(false);
  assert.equal(off.checks(), 0);
  assert.equal(off.timers.length, 0);
  await off.c.check();
  assert.equal(off.checks(), 1, "a manual check still runs");
});

test("updates: nothing happens while updates are off", async () => {
  const h = harness({ state: "off", why: "dev" });
  h.c.setAuto(true);
  await h.c.check();
  h.c.event({ kind: "downloaded", version: "9" });
  h.c.install();
  assert.equal(h.checks(), 0);
  assert.equal(h.timers.length, 0);
  assert.deepEqual(h.statuses, []);
  assert.deepEqual(h.installed, []);
});

test("updates: a release already found (macOS) stays on show through a check, even one that fails", async () => {
  const h = harness();
  const found: UpdateStatus = { state: "available", version: "0.2.0", url: "https://github.com/r" };
  h.c.event({ kind: "out", version: "0.2.0", url: "https://github.com/r" });
  h.failWith(new Error("offline"));
  await h.c.check();
  assert.equal(h.checks(), 1);
  assert.deepEqual(h.statuses, [found]);
  assert.deepEqual(h.c.status, found);
});

test("updates: the pill shows progress, then Restart; hiding one step of one version hides only that (issue 136)", () => {
  const none = new Set<string>();
  const downloading: UpdateStatus = { state: "downloading", version: "0.2.0", percent: 41.7 };
  const ready: UpdateStatus = { state: "ready", version: "0.2.0" };
  assert.deepEqual(updatePill(downloading, none), { key: "downloading:0.2.0", text: "Updating", percent: 41 });
  assert.deepEqual(updatePill(ready, none), {
    key: "ready:0.2.0",
    text: "Update ready",
    action: { kind: "restart", label: "Restart" },
  });
  assert.deepEqual(updatePill({ state: "available", version: "0.2.0", url: "https://github.com/r" }, none)?.action, {
    kind: "download",
    label: "Download",
  });
  for (const s of [{ state: "idle" }, { state: "checking" }, { state: "current", checkedAt: 0 }] as UpdateStatus[]) {
    assert.equal(updatePill(s, none), undefined, s.state);
  }
  const hid = new Set(["downloading:0.2.0"]);
  assert.equal(updatePill(downloading, hid), undefined);
  assert.ok(updatePill(ready, hid), "hiding the download still shows Update ready once");
  assert.equal(updatePill(ready, new Set(["ready:0.2.0"])), undefined);
  assert.ok(updatePill({ ...downloading, version: "0.3.0" }, hid), "a new version shows again");
});

test("updates: Restart asks first only while bots are working", () => {
  assert.equal(restartWarning([]), undefined);
  assert.equal(restartWarning(["Nova"]), "Nova is still working. Restarting stops it; it can resume afterwards.");
  assert.equal(
    restartWarning(["Nova", "Pixel"]),
    "Nova and Pixel are still working. Restarting stops them; they can resume afterwards.",
  );
  assert.equal(
    restartWarning(["Nova", "Pixel", "Comet"]),
    "3 bots are still working. Restarting stops them; they can resume afterwards.",
  );
});

test("updates: install says whether it started, and a second Restart doesn't start another", () => {
  const h = harness();
  assert.equal(h.c.install(), false, "nothing to install");
  h.c.event({ kind: "downloaded", version: "0.2.0" });
  assert.equal(h.c.install(), true);
  assert.equal(h.c.install(), true);
  assert.equal(h.installed.length, 1);
});
