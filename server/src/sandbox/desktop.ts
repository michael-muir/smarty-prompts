// The shared desktop (#167, TRD §2.6): a bot sees and works its sandbox's screen through `exec`, whatever provider
// runs it, and the person's Take control pauses that until Hand back.
import type { RunComputer, ScreenAction } from "../types.ts";
import type { ExecSink, SandboxHandle, SandboxProvider } from "./types.ts";

// The shared contract lives in types.ts; re-exported for the sandbox code that names it here.
export type { ScreenAction };

/** The shared image's screen (container/box/desktop.sh). */
export const SCREEN = { width: 1280, height: 800, display: ":1" } as const;
const MAX_TEXT = 4000;
const MAX_SCROLL = 50;
const ACTION_TIMEOUT_MS = 30_000;

export class ScreenControlledError extends Error {
  constructor() {
    super("The user has control of the screen. Wait until they hand it back.");
  }
}

/** Who has each bot's screen: the bot, or the person who took control. */
export class ControlLeases {
  private readonly taken = new Set<string>();
  private readonly listeners = new Set<(botId: string) => void>();

  takeControl(botId: string): void {
    this.taken.add(botId);
  }

  handBack(botId: string): void {
    if (!this.taken.delete(botId)) return;
    for (const l of this.listeners) l(botId);
  }

  userHasControl(botId: string): boolean {
    return this.taken.has(botId);
  }

  /** Told when a bot gets its screen back. Returns the unsubscribe function. */
  onHandBack(listener: (botId: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

const point = (x: number, y: number): [string, string] => {
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= SCREEN.width || y >= SCREEN.height) {
    throw new Error(`(${x}, ${y}) isn't on the ${SCREEN.width}×${SCREEN.height} screen.`);
  }
  return [String(x), String(y)];
};

/** The xdotool arguments for one action. Plain argv, never a shell. */
export function xdotoolArgs(a: ScreenAction): string[] {
  switch (a.kind) {
    case "move":
      return ["mousemove", ...point(a.x, a.y)];
    case "click": {
      const button = { left: "1", right: "3", middle: "2" }[a.button ?? "left"];
      return ["mousemove", ...point(a.x, a.y), "click", ...(a.double ? ["--repeat", "2"] : []), button];
    }
    case "type":
      if (typeof a.text !== "string" || a.text.length === 0 || a.text.length > MAX_TEXT) {
        throw new Error(`Type between 1 and ${MAX_TEXT} characters at a time.`);
      }
      return ["type", "--delay", "12", "--", a.text];
    case "key": {
      const keys = typeof a.keys === "string" ? a.keys.trim().split(/\s+/) : [];
      if (keys.length === 0 || keys.length > 20 || !keys.every((k) => /^[A-Za-z0-9_+]{1,40}$/.test(k))) {
        throw new Error('Keys are xdotool names like "Return" or "ctrl+l", separated by spaces.');
      }
      return ["key", "--", ...keys];
    }
    case "scroll": {
      const steps = (n: number) => {
        if (!Number.isInteger(n) || Math.abs(n) > MAX_SCROLL) throw new Error(`Scroll at most ${MAX_SCROLL} steps.`);
        return Math.abs(n);
      };
      const args = ["mousemove", ...point(a.x, a.y)];
      const dy = steps(a.dy);
      const dx = steps(a.dx);
      if (dy) args.push("click", "--repeat", String(dy), a.dy > 0 ? "5" : "4");
      if (dx) args.push("click", "--repeat", String(dx), a.dx > 0 ? "7" : "6");
      return args;
    }
    case "drag":
      return [
        "mousemove",
        ...point(a.from[0], a.from[1]),
        "mousedown",
        "1",
        "mousemove",
        ...point(a.to[0], a.to[1]),
        "mouseup",
        "1",
      ];
    default:
      throw new Error("Unknown screen action.");
  }
}

/**
 * A run's screen and browser on a sandbox with the shared desktop; undefined when it has no browser. `ready` runs
 * before each call (a cloud sandbox starts its desktop on first use, #170).
 */
export function desktopTools(
  provider: SandboxProvider,
  h: SandboxHandle,
  leases: ControlLeases,
  ready: (signal: AbortSignal) => Promise<void> = async () => {},
): RunComputer | undefined {
  const browser = provider.pageBrowser;
  if (!browser) return undefined;
  const desktop = new SharedDesktop(provider, leases);
  return {
    screen: {
      screenshot: async (signal) => (await ready(signal), desktop.screenshot(h, signal)),
      act: async (actions, signal) => (await ready(signal), desktop.act(h, actions, signal)),
    },
    browser: {
      navigate: async (url, signal) => (await ready(signal), browser.navigate(h, url, signal)),
      snapshot: async (signal) => (await ready(signal), browser.snapshot(h, signal)),
      act: async (action, signal) => (await ready(signal), browser.act(h, action, signal)),
    },
  };
}

export class SharedDesktop {
  private readonly provider: SandboxProvider;
  private readonly leases: ControlLeases;

  constructor(provider: SandboxProvider, leases: ControlLeases) {
    this.provider = provider;
    this.leases = leases;
  }

  /** The screen as PNG bytes. Looking is allowed while the person has control; acting isn't. */
  async screenshot(h: SandboxHandle, signal: AbortSignal): Promise<Uint8Array> {
    const chunks: Buffer[] = [];
    let err = "";
    // The PNG arrives as text-decoded chunks from the sink, so it's sent base64 and decoded here.
    const sink: ExecSink = {
      stdout: (c) => chunks.push(Buffer.from(c)),
      stderr: (c) => {
        err += c;
      },
    };
    const r = await this.provider.exec(
      h,
      {
        argv: ["sh", "-c", "import -window root png:- | base64 -w0"],
        env: { DISPLAY: SCREEN.display },
        timeoutMs: ACTION_TIMEOUT_MS,
      },
      sink,
      signal,
    );
    if (r.exitCode !== 0) throw new Error(`Couldn't take a screenshot: ${err.trim() || "it was stopped"}`);
    return new Uint8Array(Buffer.from(Buffer.concat(chunks).toString("utf8"), "base64"));
  }

  /** Does the actions in order; refused while the person has control. */
  async act(h: SandboxHandle, actions: readonly ScreenAction[], signal: AbortSignal): Promise<void> {
    const argvs = actions.map(xdotoolArgs); // every action checked before any runs
    for (const args of argvs) {
      // Checked before each one: Take control can come mid-batch.
      if (this.leases.userHasControl(h.botId)) throw new ScreenControlledError();
      let err = "";
      const r = await this.provider.exec(
        h,
        { argv: ["xdotool", ...args], env: { DISPLAY: SCREEN.display }, timeoutMs: ACTION_TIMEOUT_MS },
        {
          stdout: () => {},
          stderr: (c) => {
            err += c;
          },
        },
        signal,
      );
      if (r.exitCode !== 0) throw new Error(`The screen action failed: ${err.trim() || "it was stopped"}`);
    }
  }
}
