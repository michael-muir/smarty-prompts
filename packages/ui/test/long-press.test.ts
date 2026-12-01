// The long press on a message (#174): fires after the hold, for touch and pen only, and not when the finger moves.
import assert from "node:assert/strict";
import { test } from "node:test";
import { LONG_PRESS_MS, LongPress, MOVE_TOLERANCE_PX } from "../src/chat/long-press.ts";

function fakeTimers() {
  const pending = new Map<number, { run: () => void; ms: number }>();
  let next = 0;
  return {
    timers: {
      set: (run: () => void, ms: number) => {
        next += 1;
        pending.set(next, { run, ms });
        return next;
      },
      clear: (handle: unknown) => void pending.delete(handle as number),
    },
    /** Runs whatever is due after `ms`. */
    elapse(ms: number) {
      for (const [id, t] of [...pending]) {
        if (t.ms <= ms) {
          pending.delete(id);
          t.run();
        }
      }
    },
    get count() {
      return pending.size;
    },
  };
}

const touch = (x = 0, y = 0) => ({ pointerType: "touch", clientX: x, clientY: y });

test("long press: a touch held long enough fires once and marks the click to skip", () => {
  const t = fakeTimers();
  let fired = 0;
  const press = new LongPress(() => fired++, t.timers);
  press.down(touch());
  t.elapse(LONG_PRESS_MS - 1);
  assert.equal(fired, 0);
  t.elapse(LONG_PRESS_MS);
  assert.equal(fired, 1);
  assert.equal(press.fired, true);
  press.down(touch());
  assert.equal(press.fired, false, "a new press starts clean");
});

test("long press: lifting early, moving or a mouse never fires", () => {
  const t = fakeTimers();
  let fired = 0;
  const press = new LongPress(() => fired++, t.timers);
  press.down(touch());
  press.cancel();
  t.elapse(LONG_PRESS_MS);
  press.down(touch(0, 0));
  press.move(touch(MOVE_TOLERANCE_PX - 1, 0));
  assert.equal(t.count, 1, "a small wobble keeps the press");
  press.move(touch(0, MOVE_TOLERANCE_PX + 1));
  t.elapse(LONG_PRESS_MS);
  press.down({ pointerType: "mouse", clientX: 0, clientY: 0 });
  t.elapse(LONG_PRESS_MS);
  assert.equal(fired, 0);
  assert.equal(t.count, 0);
  press.down({ pointerType: "pen", clientX: 0, clientY: 0 });
  t.elapse(LONG_PRESS_MS);
  assert.equal(fired, 1, "a pen counts");
});
