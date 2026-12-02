// Browser tools (#169): open pages in the bot's computer's Chromium, read them, and act on them by ref. Made per run
// for the bot's sandbox; the run's tool list adds them.
import { formatSnapshot } from "../sandbox/browser.ts";
import type { PageAction, SandboxHandle, SandboxPageBrowser } from "../sandbox/types.ts";
import type { RunComputer } from "../types.ts";
import type { Tool, ToolResult } from "./types.ts";

const failed = (err: unknown): ToolResult => ({ ok: false, output: err instanceof Error ? err.message : String(err) });
const at = (p: { url: string; title: string }) => `Now on ${p.title || "(no title)"} — ${p.url}`;

/** The browser tools for one sandbox's Chromium. */
export function browserTools(browser: SandboxPageBrowser, handle: SandboxHandle): Tool[] {
  return browserToolsFor({
    navigate: (url, signal) => browser.navigate(handle, url, signal),
    snapshot: (signal) => browser.snapshot(handle, signal),
    act: (a, signal) => browser.act(handle, a, signal),
  });
}

/** The browser tools for a run's browser, already bound to the bot's sandbox (#169). */
export function browserToolsFor(browser: NonNullable<RunComputer["browser"]>): Tool[] {
  const navigate: Tool = {
    spec: {
      name: "browser_navigate",
      description: "Open a web page (http or https) in your computer's browser.",
      inputSchema: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
    },
    approval: "ask",
    summarize: (input) => `Opening ${String(input.url ?? "a page").slice(0, 80)}`,
    async run(input, ctx) {
      try {
        return { ok: true, output: at(await browser.navigate(String(input.url ?? ""), ctx.signal)) };
      } catch (err) {
        return failed(err);
      }
    },
  };
  const snapshot: Tool = {
    spec: {
      name: "browser_snapshot",
      description:
        "Read the page open in your browser: its text, and its links, buttons and fields, each with a ref to act on.",
      inputSchema: { type: "object", properties: {} },
    },
    approval: "none",
    summarize: () => "Reading the page",
    async run(_input, ctx) {
      try {
        return { ok: true, output: formatSnapshot(await browser.snapshot(ctx.signal)) };
      } catch (err) {
        return failed(err);
      }
    },
  };
  const act: Tool = {
    spec: {
      name: "browser_act",
      description:
        "Act on an element from the latest snapshot by its ref: click it, type text into it, press a key (Enter, Tab, Escape, Backspace, arrows) or select an option's value.",
      inputSchema: {
        type: "object",
        properties: {
          ref: { type: "integer" },
          action: { type: "string", enum: ["click", "type", "press", "select"] },
          text: { type: "string" },
        },
        required: ["ref", "action"],
      },
    },
    approval: "ask",
    summarize: (input) => `${String(input.action ?? "Using")} on the page`,
    async run(input, ctx) {
      try {
        const a: PageAction = {
          ref: Number(input.ref),
          action: input.action as PageAction["action"],
          ...(typeof input.text === "string" ? { text: input.text } : {}),
        };
        return { ok: true, output: at(await browser.act(a, ctx.signal)) };
      } catch (err) {
        return failed(err);
      }
    },
  };
  return [navigate, snapshot, act];
}
