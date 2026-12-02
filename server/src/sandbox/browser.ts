// The sandbox's browser (#169): Chromium's DevTools stays on the sandbox's loopback, and each call is one `exec` of the
// image's DevTools client (container/box/cdp.py), which answers with one JSON object.
import type {
  PageAction,
  PageLocation,
  PageSnapshot,
  SandboxHandle,
  SandboxPageBrowser,
  SandboxProvider,
} from "./types.ts";

export const CDP_SCRIPT = "/opt/smarty/cdp.py";
const CALL_TIMEOUT_MS = 30_000;
const MAX_TEXT = 4000;
const ACTIONS = new Set(["click", "type", "press", "select"]);

const ERRORS: Record<string, string> = {
  no_ref: "There's no element with that ref now. Take a snapshot first, and use a ref from it.",
  unknown_key: "Press one of Enter, Tab, Escape, Backspace, ArrowUp, ArrowDown, ArrowLeft, ArrowRight.",
  unknown_op: "The browser didn't understand the request.",
};

/** A URL the browser may open: web pages and the blank page, nothing local or scripted. */
export function checkUrl(url: unknown): string {
  if (typeof url !== "string" || url.length > 4000) throw new Error("Give a URL.");
  if (url === "about:blank") return url;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`"${url.slice(0, 100)}" isn't a URL.`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("Only http and https pages can be opened.");
  return u.toString();
}

export function checkAction(a: PageAction): PageAction {
  if (!Number.isInteger(a.ref) || a.ref < 1) throw new Error("ref is a number from the snapshot.");
  if (!ACTIONS.has(a.action)) throw new Error("action is one of click, type, press, select.");
  if (a.action !== "click" && (typeof a.text !== "string" || a.text.length > MAX_TEXT)) {
    throw new Error(`text is needed for ${a.action}, at most ${MAX_TEXT} characters.`);
  }
  return a.action === "click" ? { ref: a.ref, action: "click" } : { ref: a.ref, action: a.action, text: a.text ?? "" };
}

export class ExecPageBrowser implements SandboxPageBrowser {
  private readonly provider: SandboxProvider;

  constructor(provider: SandboxProvider) {
    this.provider = provider;
  }

  private async call(
    h: SandboxHandle,
    req: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>> {
    let out = "";
    let err = "";
    const r = await this.provider.exec(
      h,
      { argv: ["python3", CDP_SCRIPT, JSON.stringify(req)], timeoutMs: CALL_TIMEOUT_MS },
      {
        stdout: (c) => {
          out += c;
        },
        stderr: (c) => {
          err += c;
        },
      },
      signal,
    );
    if (r.aborted) throw new Error("Stopped.");
    if (r.timedOut) throw new Error("The browser didn't answer in time.");
    let parsed: unknown;
    try {
      parsed = JSON.parse(out);
    } catch {
      throw new Error(`The browser isn't available: ${(err || out).trim().slice(0, 300) || `exit code ${r.exitCode}`}`);
    }
    if (typeof parsed !== "object" || parsed === null) throw new Error("The browser gave no answer.");
    const res = parsed as Record<string, unknown>;
    if (typeof res.error === "string") {
      throw new Error(ERRORS[res.error] ?? `The browser failed: ${String(res.message ?? res.error).slice(0, 300)}`);
    }
    return res;
  }

  async navigate(h: SandboxHandle, url: string, signal: AbortSignal): Promise<PageLocation> {
    return location(await this.call(h, { op: "navigate", url: checkUrl(url) }, signal));
  }

  async snapshot(h: SandboxHandle, signal: AbortSignal): Promise<PageSnapshot> {
    const r = await this.call(h, { op: "snapshot" }, signal);
    const elements: PageSnapshot["elements"] = [];
    for (const e of Array.isArray(r.elements) ? r.elements : []) {
      if (typeof e !== "object" || e === null) continue;
      const x = e as Record<string, unknown>;
      if (typeof x.ref !== "number") continue;
      elements.push({
        ref: x.ref,
        role: String(x.role ?? ""),
        name: String(x.name ?? ""),
        ...(typeof x.value === "string" ? { value: x.value } : {}),
      });
    }
    return { ...location(r), text: typeof r.text === "string" ? r.text : "", elements };
  }

  async act(h: SandboxHandle, act: PageAction, signal: AbortSignal): Promise<PageLocation> {
    return location(await this.call(h, { op: "act", ...checkAction(act) }, signal));
  }
}

const location = (r: Record<string, unknown>): PageLocation => ({
  url: typeof r.url === "string" ? r.url : "",
  title: typeof r.title === "string" ? r.title : "",
});

/** A snapshot as the model reads it. */
export function formatSnapshot(s: PageSnapshot): string {
  const lines = s.elements.map((e) => `[${e.ref}] ${e.role} "${e.name}"${e.value ? ` = "${e.value}"` : ""}`);
  return [
    `${s.title || "(no title)"} — ${s.url}`,
    "",
    s.text,
    "",
    "Elements:",
    ...(lines.length ? lines : ["(none)"]),
  ].join("\n");
}
