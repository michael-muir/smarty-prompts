// The desktop Platform hands every UI call to the preload's API unchanged, with its arguments and results.
import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_SETTINGS } from "../../packages/contracts/src/settings.ts";
import { desktopPlatform } from "../src/renderer/desktop-platform.ts";
import type { DesktopApi, StreamEvent } from "../src/shared/ipc.ts";

let cancelled: () => void = () => {};

function fakeApi(log: unknown[][]): DesktopApi {
  const stop = () => log.push(["stop"]);
  return {
    call: async (name, ...args) => {
      log.push(["call", name, ...args]);
      return { ok: true, value: [] } as never;
    },
    callWithId: async (id, name, ...args) => {
      log.push(["callWithId", typeof id, name, ...args]);
      // Answers only once cancelled, like a long call stopped from the UI.
      return new Promise((resolve) => {
        cancelled = () => resolve({ ok: false, error: { message: "Stopped.", status: 0 } });
      });
    },
    cancelCall: (id) => {
      log.push(["cancelCall", typeof id]);
      cancelled();
    },
    connection: async () => {
      log.push(["connection"]);
      return { ok: true, url: "http://127.0.0.1:1", spawned: false };
    },
    version: async () => "1.2.3",
    subscribe: (botId, since, onEvent) => {
      log.push(["subscribe", botId, since]);
      onEvent({ kind: "ended" });
      return stop;
    },
    subscribeRoom: (roomId, since, onEvent) => {
      log.push(["subscribeRoom", roomId, since]);
      onEvent({ kind: "ended" });
      return stop;
    },
    activity: (onEvent) => {
      log.push(["activity"]);
      onEvent({ kind: "activity", bots: [] });
      return stop;
    },
    ready: (count) => log.push(["ready", count]),
    settings: {
      get: async () => DEFAULT_SETTINGS,
      set: async (patch) => ({ ...DEFAULT_SETTINGS, ...patch }),
      onChange: () => stop,
      onOpen: () => stop,
    },
    updates: {
      get: async () => ({ state: "off", reason: "dev" }) as never,
      check: async () => {
        log.push(["check"]);
      },
      install: async () => true,
      onStatus: () => stop,
    },
    chooseWhere: async (choice) => {
      log.push(["where", choice.kind]);
      return { ok: true };
    },
    onFullScreen: (listener) => {
      listener(true);
      return stop;
    },
    teach: {
      start: async () => {
        log.push(["teach:start"]);
      },
      stop: async () => ({ frames: [new Uint8Array([1])], mimeType: "image/jpeg", seconds: 2 }),
      discard: async () => {
        log.push(["teach:discard"]);
      },
      onStopped: (listener) => {
        listener();
        return stop;
      },
    },
  };
}

test("desktop platform: gateway calls and streams go to the preload's API as they are", async () => {
  const log: unknown[][] = [];
  const p = desktopPlatform(fakeApi(log));
  assert.equal(p.kind, "desktop");
  assert.deepEqual(await p.gateway.call("listBots"), { ok: true, value: [] });
  assert.deepEqual(await p.gateway.call("deleteKey", "claude"), { ok: true, value: [] });
  assert.equal((await p.gateway.connection()).ok, true);
  const events: StreamEvent[] = [];
  p.gateway.subscribe("nova", 4, (e) => events.push(e))();
  p.gateway.subscribeRoom("room-1", 2, (e) => events.push(e))();
  p.gateway.activity((e) => events.push(e))();
  assert.deepEqual(log, [
    ["call", "listBots"],
    ["call", "deleteKey", "claude"],
    ["connection"],
    ["subscribe", "nova", 4],
    ["stop"],
    ["subscribeRoom", "room-1", 2],
    ["stop"],
    ["activity"],
    ["stop"],
  ]);
  assert.deepEqual(
    events.map((e) => e.kind),
    ["ended", "ended", "activity"],
  );
});

test("desktop platform: version, ready, settings, updates and the window are the desktop's", async () => {
  const log: unknown[][] = [];
  const p = desktopPlatform(fakeApi(log));
  assert.equal(await p.version(), "1.2.3");
  p.ready(3);
  assert.deepEqual(await p.settings.get(), DEFAULT_SETTINGS);
  assert.ok(p.updates, "the desktop installs its own updates");
  await p.updates.check();
  assert.equal(await p.updates.install(), true);
  let full: boolean | undefined;
  assert.ok(p.window, "the desktop has a window");
  p.window.onFullScreen((f) => {
    full = f;
  });
  assert.equal(full, true);
  assert.ok(p.where, "the desktop chooses where bots run");
  assert.deepEqual(await p.where.choose({ kind: "local" }), { ok: true });
  assert.deepEqual(log, [["ready", 3], ["check"], ["where", "local"]]);
});

test("desktop platform: recording the screen goes to the main process, and discard deletes it (#261)", async () => {
  const log: unknown[][] = [];
  const p = desktopPlatform(fakeApi(log));
  assert.ok(p.recordScreen, "the desktop records the screen");
  const rec = await p.recordScreen();
  // The fake main process says "stopped" as soon as anyone listens: before start resolved, here.
  let late = false;
  rec.onStopped(() => {
    late = true;
  });
  await Promise.resolve();
  assert.equal(late, true, "a stop before listening still reaches a listener added later");
  assert.deepEqual(await rec.stop(), { frames: [new Uint8Array([1])], mimeType: "image/jpeg", seconds: 2 });
  await rec.discard();
  assert.deepEqual(log, [["teach:start"], ["stop"], ["teach:discard"]]);
});

test("desktop platform: an abortable call carries an id, and aborting it cancels that call in main", async () => {
  const log: unknown[][] = [];
  const p = desktopPlatform(fakeApi(log));
  assert.ok(p.gateway.callAbortable);
  const controller = new AbortController();
  const pending = p.gateway.callAbortable(controller.signal, "teachInfo", "nova");
  controller.abort();
  assert.deepEqual(await pending, { ok: false, error: { message: "Stopped.", status: 0 } });
  assert.deepEqual(log, [
    ["callWithId", "string", "teachInfo", "nova"],
    ["cancelCall", "string"],
  ]);
  const already = new AbortController();
  already.abort();
  assert.equal((await p.gateway.callAbortable(already.signal, "teachInfo", "nova")).ok, false);
  assert.equal(log.length, 2, "an already-aborted call isn't sent");
});
