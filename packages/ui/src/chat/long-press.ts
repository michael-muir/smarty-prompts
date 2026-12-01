// A long press (issue 174): on a phone, holding a message opens its actions. Touch and pen only; a mouse right-clicks.
import { type PointerEvent as ReactPointerEvent, useEffect, useMemo, useRef } from "react";

export const LONG_PRESS_MS = 500;
/** A finger that moves further than this is scrolling, not pressing. */
export const MOVE_TOLERANCE_PX = 10;

type Timers = { set(run: () => void, ms: number): unknown; clear(handle: unknown): void };
const realTimers: Timers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

type Point = { pointerType: string; clientX: number; clientY: number };

/** The press itself, apart from React and the DOM, so it can be tested with a fake clock. */
export class LongPress {
  private timer: unknown;
  private start: { x: number; y: number } | undefined;
  /** The press fired: the click that follows the finger lifting must not also act. */
  fired = false;

  private readonly onLongPress: () => void;
  private readonly timers: Timers;

  constructor(onLongPress: () => void, timers: Timers = realTimers) {
    this.onLongPress = onLongPress;
    this.timers = timers;
  }

  down(e: Point): void {
    this.cancel();
    this.fired = false;
    if (e.pointerType !== "touch" && e.pointerType !== "pen") return;
    this.start = { x: e.clientX, y: e.clientY };
    this.timer = this.timers.set(() => {
      this.timer = undefined;
      this.start = undefined;
      this.fired = true;
      this.onLongPress();
    }, LONG_PRESS_MS);
  }

  move(e: Point): void {
    if (!this.start) return;
    if (Math.hypot(e.clientX - this.start.x, e.clientY - this.start.y) > MOVE_TOLERANCE_PX) this.cancel();
  }

  cancel(): void {
    if (this.timer !== undefined) this.timers.clear(this.timer);
    this.timer = undefined;
    this.start = undefined;
  }
}

/** Pointer handlers for an element; `enabled` false (not a phone) gives none. */
export function useLongPress(onLongPress: () => void, enabled: boolean) {
  const latest = useRef(onLongPress);
  latest.current = onLongPress;
  const press = useMemo(() => new LongPress(() => latest.current()), []);
  useEffect(() => () => press.cancel(), [press]);
  return useMemo(() => {
    if (!enabled) return {};
    return {
      onPointerDown: (e: ReactPointerEvent) => press.down(e),
      onPointerMove: (e: ReactPointerEvent) => press.move(e),
      onPointerUp: () => press.cancel(),
      onPointerCancel: () => press.cancel(),
      // The system's own long-press menu, and the click as the finger lifts, would act a second time.
      onContextMenu: (e: { preventDefault(): void }) => {
        if (press.fired) e.preventDefault();
      },
      onClickCapture: (e: { preventDefault(): void; stopPropagation(): void }) => {
        if (!press.fired) return;
        press.fired = false;
        e.preventDefault();
        e.stopPropagation();
      },
    };
  }, [enabled, press]);
}
