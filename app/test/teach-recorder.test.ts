// Tests for the teach recorder (#261): frames to a temp folder on a timer, the indicator, sampling and deleting.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { removeLeftovers, SAMPLE_FRAMES, sampleIndexes, TeachRecorder } from "../src/main/teach-recorder.ts";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function setup(capture?: () => Promise<Uint8Array>) {
  const tempDir = mkdtempSync(join(tmpdir(), "smarty-teach-test-"));
  const events: string[] = [];
  let pressStop: () => void = () => {};
  let n = 0;
  const recorder = new TeachRecorder({
    tempDir,
    intervalMs: 10,
    capture:
      capture ??
      (async () => {
        n += 1;
        return new Uint8Array([n]);
      }),
    indicator: {
      open: (onStop) => {
        events.push("open");
        pressStop = onStop;
      },
      tick: () => {},
      close: () => events.push("close"),
    },
    onStopped: () => events.push("stopped"),
  });
  const folders = () => readdirSync(tempDir);
  return { recorder, events, folders, tempDir, stopButton: () => pressStop() };
}

test("sampleIndexes: all frames when few, else evenly spread with the first and the last", () => {
  assert.deepEqual(sampleIndexes(0, 12), []);
  assert.deepEqual(sampleIndexes(3, 12), [0, 1, 2]);
  assert.deepEqual(sampleIndexes(100, 5), [0, 25, 50, 74, 99]);
  assert.deepEqual(sampleIndexes(10, 1), [9]);
  const many = sampleIndexes(600, SAMPLE_FRAMES);
  assert.equal(many.length, SAMPLE_FRAMES);
  assert.equal(many[0], 0);
  assert.equal(many.at(-1), 599);
});

test("recording writes frames on a timer to its own temp folder, with the indicator open until stop", async () => {
  const { recorder, events, folders, tempDir } = setup();
  try {
    await recorder.start();
    assert.equal(recorder.recording, true);
    assert.deepEqual(events, ["open"]);
    const [folder] = folders();
    assert.ok(folder?.startsWith("smarty-teach-"));
    await wait(80);
    const written = readdirSync(join(tempDir, folder ?? ""));
    assert.ok(written.length >= 3, `frames written: ${written.length}`);
    assert.ok(written.includes("frame-0001.jpg"));
    const out = await recorder.stop();
    assert.equal(recorder.recording, false);
    assert.deepEqual(events, ["open", "close"], "the app asked, so it isn't told");
    assert.equal(out.mimeType, "image/jpeg");
    assert.ok(out.frames.length >= 3 && out.frames.length <= SAMPLE_FRAMES);
    assert.deepEqual(out.frames[0], new Uint8Array([1]));
    assert.ok(out.seconds >= 1);
    assert.equal(folders().length, 1, "the files stay until discard");
    await recorder.discard();
    assert.deepEqual(folders(), [], "discard deletes the folder");
  } finally {
    await recorder.discard();
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("Stop on the indicator ends the recording and tells the app", async () => {
  const { recorder, events, stopButton, tempDir } = setup();
  try {
    await recorder.start();
    stopButton();
    assert.equal(recorder.recording, false);
    assert.deepEqual(events, ["open", "close", "stopped"]);
    assert.ok((await recorder.stop()).frames.length >= 1);
  } finally {
    await recorder.discard();
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("a new recording deletes the old one", async () => {
  const { recorder, folders, tempDir } = setup();
  try {
    await recorder.start();
    const first = folders()[0];
    await recorder.stop();
    await recorder.start();
    assert.equal(folders().length, 1);
    assert.notEqual(folders()[0], first);
    assert.equal(existsSync(join(tempDir, first ?? "x")), false);
  } finally {
    await recorder.discard();
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("a screen that can't be captured fails start with a plain message and leaves nothing behind", async () => {
  const { recorder, events, folders, tempDir } = setup(async () => {
    throw new Error("denied");
  });
  try {
    await assert.rejects(recorder.start(), /couldn't be recorded \(denied\)/);
    assert.equal(recorder.recording, false);
    assert.deepEqual(events, []);
    assert.deepEqual(folders(), []);
    await assert.rejects(recorder.stop(), /no recording/);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("a capture failing mid-way stops the recording, tells the app, and keeps the frames so far", async () => {
  let n = 0;
  const { recorder, events, tempDir } = setup(async () => {
    n += 1;
    if (n > 2) throw new Error("gone");
    return new Uint8Array([n]);
  });
  try {
    await recorder.start();
    await wait(60);
    assert.equal(recorder.recording, false);
    assert.deepEqual(events, ["open", "close", "stopped"]);
    const out = await recorder.stop();
    assert.equal(out.frames.length, 2);
    assert.match(out.cutShort ?? "", /couldn't be recorded \(gone\)/, "the person is told why it ended early");
  } finally {
    await recorder.discard();
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("two starts at once leave one recording running and one folder", async () => {
  const { recorder, folders, tempDir } = setup();
  try {
    const first = recorder.start();
    const second = recorder.start();
    await assert.rejects(first, /stopped before it started/);
    await second;
    assert.equal(recorder.recording, true);
    assert.equal(folders().length, 1);
    await recorder.discard();
    assert.equal(recorder.recording, false);
    assert.deepEqual(folders(), []);
  } finally {
    await recorder.discard();
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("a discard while the first frame is captured stops the start and deletes its folder", async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const { recorder, events, folders, tempDir } = setup(async () => {
    await gate;
    return new Uint8Array([1]);
  });
  try {
    const starting = recorder.start();
    await wait(10);
    const discarding = recorder.discard();
    release();
    await assert.rejects(starting, /stopped before it started/);
    await discarding;
    assert.equal(recorder.recording, false);
    assert.deepEqual(events, [], "the indicator never opened");
    assert.deepEqual(folders(), []);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("discardNow deletes at once (quitting), and leftovers from a crash are removed", async () => {
  const { recorder, folders, tempDir } = setup();
  try {
    await recorder.start();
    recorder.discardNow();
    assert.equal(recorder.recording, false);
    assert.deepEqual(folders(), []);
    mkdirSync(join(tempDir, "smarty-teach-left"));
    mkdirSync(join(tempDir, "someone-else"));
    removeLeftovers(tempDir);
    assert.deepEqual(folders(), ["someone-else"]);
  } finally {
    await recorder.discard();
    rmSync(tempDir, { recursive: true, force: true });
  }
});
