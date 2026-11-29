// Prompt history in the message box (issue 121): Up and Down bring back prompts sent in this chat, as a terminal does.
// Pure steps plus a per-chat list kept while the app is open; the transcript already keeps every prompt for good.

export type Direction = "up" | "down";

/** While browsing: how far back from the newest (0), the text being written before, and the entry shown. */
export interface Browsing {
  index: number;
  saved: string;
  shown: string;
}

const MAX_HISTORY = 100;
const lists = new Map<string, string[]>();
// Outside the composer, which remounts on every bot or thread switch: leaving a chat mid-browse and coming back
// must still let Down bring the draft back.
const positions = new Map<string, Browsing>();

export const browsingFor = (key: string): Browsing | undefined => positions.get(key);

export function setBrowsing(key: string, state: Browsing | undefined): void {
  if (state) positions.set(key, state);
  else positions.delete(key);
}

export const historyFor = (key: string): readonly string[] => lists.get(key) ?? [];

/** A sent prompt. A repeat of the newest is kept once, so Up doesn't show the same prompt twice in a row. */
export function remember(key: string, text: string): void {
  if (text === "") return;
  const list = lists.get(key) ?? [];
  if (list[list.length - 1] === text) return;
  list.push(text);
  if (list.length > MAX_HISTORY) list.splice(0, list.length - MAX_HISTORY);
  lists.set(key, list);
}

/**
 * Whether an arrow key steps through the history, with no selection. Down acts on the last line. Up acts on the first
 * line, but only on an empty field, a recalled prompt, or with the caret at the very start: a long prompt that wraps
 * has no line break, and Up there moves up a row as usual (it reaches the start, and the next Up recalls).
 */
export function onEdge(text: string, start: number, end: number, direction: Direction, browsing: boolean): boolean {
  if (start !== end) return false;
  if (direction === "down") return !text.slice(end).includes("\n");
  return !text.slice(0, start).includes("\n") && (browsing || text === "" || start === 0);
}

/**
 * One step through the history, or undefined when the key should do what it normally does. A field that no longer
 * holds the entry shown has been edited: browsing is over and that text is the draft, kept like any other.
 */
export function browse(
  history: readonly string[],
  state: Browsing | undefined,
  current: string,
  direction: Direction,
): { text: string; state: Browsing | undefined } | undefined {
  const browsing = state && state.shown === current ? state : undefined;
  if (direction === "up") {
    const index = browsing ? browsing.index + 1 : 0;
    const text = history[history.length - 1 - index];
    if (text === undefined) return undefined;
    return { text, state: { index, saved: browsing ? browsing.saved : current, shown: text } };
  }
  if (!browsing) return undefined;
  if (browsing.index === 0) return { text: browsing.saved, state: undefined };
  const index = browsing.index - 1;
  const text = history[history.length - 1 - index];
  if (text === undefined) return { text: browsing.saved, state: undefined };
  return { text, state: { ...browsing, index, shown: text } };
}
