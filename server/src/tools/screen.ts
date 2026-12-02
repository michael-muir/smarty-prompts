// Screen tools (#167): look at and work the bot's desktop through the shared desktop. Made per run for the bot's
// sandbox; the run's tool list adds them (the tool layer, FR-SB-1). Refused while the user has taken control.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ScreenAction, ScreenControlledError, type SharedDesktop } from "../sandbox/desktop.ts";
import type { SandboxHandle } from "../sandbox/types.ts";
import type { RunComputer } from "../types.ts";
import type { Tool } from "./types.ts";

/** Where screenshots are saved, inside the workspace; the path is for models that can't read images. */
export const SHOTS_DIR = ".screen";
const MAX_ACTIONS = 20;

const num = (v: unknown, name: string): number => {
  if (typeof v !== "number") throw new Error(`${name} must be a number.`);
  return v;
};

/** One action from the model's input; throws with a message for the model when it's malformed. */
export function readAction(raw: unknown): ScreenAction {
  if (typeof raw !== "object" || raw === null) throw new Error("Each action is an object.");
  const a = raw as Record<string, unknown>;
  switch (a.kind) {
    case "click": {
      const button = a.button === "right" || a.button === "middle" ? a.button : "left";
      return { kind: "click", x: num(a.x, "x"), y: num(a.y, "y"), button, double: a.double === true };
    }
    case "move":
      return { kind: "move", x: num(a.x, "x"), y: num(a.y, "y") };
    case "type":
      if (typeof a.text !== "string") throw new Error("text must be a string.");
      return { kind: "type", text: a.text };
    case "key":
      if (typeof a.keys !== "string") throw new Error("keys must be a string.");
      return { kind: "key", keys: a.keys };
    case "scroll":
      return { kind: "scroll", x: num(a.x, "x"), y: num(a.y, "y"), dx: num(a.dx ?? 0, "dx"), dy: num(a.dy ?? 0, "dy") };
    case "drag":
      return {
        kind: "drag",
        from: [num(a.from_x, "from_x"), num(a.from_y, "from_y")],
        to: [num(a.to_x, "to_x"), num(a.to_y, "to_y")],
      };
    default:
      throw new Error("kind is one of click, move, type, key, scroll, drag.");
  }
}

/** The screen tools for one sandbox, through the shared desktop. */
export function screenTools(desktop: SharedDesktop, handle: SandboxHandle): Tool[] {
  return screenToolsFor({
    screenshot: (signal) => desktop.screenshot(handle, signal),
    act: (actions, signal) => desktop.act(handle, actions, signal),
  });
}

/** The screen tools for a run's screen, already bound to the bot's sandbox (#167). */
export function screenToolsFor(desktop: NonNullable<RunComputer["screen"]>): Tool[] {
  const screenshot: Tool = {
    spec: {
      name: "screenshot",
      description: "Take a screenshot of your computer's screen (1280×800). Saves a PNG in your workspace.",
      inputSchema: { type: "object", properties: {} },
    },
    approval: "none",
    screen: true,
    summarize: () => "Looking at the screen",
    async run(_input, ctx) {
      try {
        const png = await desktop.screenshot(ctx.signal);
        const dir = join(ctx.workspaceDir, SHOTS_DIR);
        await mkdir(dir, { recursive: true });
        const name = `screen-${Date.now()}.png`;
        await writeFile(join(dir, name), png);
        // The image goes to a model that can read images; others get the path (#167).
        return {
          ok: true,
          output: `Saved the screen to ${SHOTS_DIR}/${name} (${png.length} bytes).`,
          image: { data: png, mimeType: "image/png" },
        };
      } catch (err) {
        return { ok: false, output: err instanceof Error ? err.message : String(err) };
      }
    },
  };

  const act: Tool = {
    spec: {
      name: "screen_actions",
      description:
        "Do actions on your computer's screen, in order: click, move, type, key (xdotool names like Return or ctrl+l), scroll, drag. Coordinates are pixels on the 1280×800 screen.",
      inputSchema: {
        type: "object",
        properties: {
          actions: {
            type: "array",
            maxItems: MAX_ACTIONS,
            items: {
              type: "object",
              properties: {
                kind: { type: "string", enum: ["click", "move", "type", "key", "scroll", "drag"] },
                x: { type: "integer" },
                y: { type: "integer" },
                button: { type: "string", enum: ["left", "right", "middle"] },
                double: { type: "boolean" },
                text: { type: "string" },
                keys: { type: "string" },
                dx: { type: "integer" },
                dy: { type: "integer" },
                from_x: { type: "integer" },
                from_y: { type: "integer" },
                to_x: { type: "integer" },
                to_y: { type: "integer" },
              },
              required: ["kind"],
            },
          },
        },
        required: ["actions"],
      },
    },
    approval: "ask",
    screen: true,
    summarize: (input) => {
      const n = Array.isArray(input.actions) ? input.actions.length : 0;
      return `Using the screen (${n} action${n === 1 ? "" : "s"})`;
    },
    async run(input, ctx) {
      try {
        if (!Array.isArray(input.actions) || input.actions.length === 0 || input.actions.length > MAX_ACTIONS) {
          throw new Error(`Give between 1 and ${MAX_ACTIONS} actions.`);
        }
        await desktop.act(input.actions.map(readAction), ctx.signal);
        return { ok: true, output: "Done." };
      } catch (err) {
        if (err instanceof ScreenControlledError) return { ok: false, output: err.message };
        return { ok: false, output: err instanceof Error ? err.message : String(err) };
      }
    },
  };
  return [screenshot, act];
}
