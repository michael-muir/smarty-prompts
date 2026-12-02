// The SandboxProvider contract (#166, TRD §2.6): what every kind of bot computer supplies, whatever runs it.
import type { SandboxRef } from "../types.ts";

export type SandboxProviderId = "docker" | "e2b" | "daytona" | "boat" | "local";

/** A bot's computer, as `ensure` returns it. Plain data: it can be kept and passed around. */
export interface SandboxHandle {
  readonly botId: string;
  readonly provider: SandboxProviderId;
  /** The workspace's path inside the sandbox, where commands start. */
  readonly home: string;
  /** The bot's workspace folder on the gateway's host. */
  readonly workspaceDir: string;
  /** How the agent CLIs reach a container (#100); absent for providers they can't run in. */
  readonly ref?: SandboxRef;
}

export interface ExecRequest {
  /** The program and its arguments; no shell unless argv starts one. */
  readonly argv: readonly string[];
  /** Where it runs, inside the sandbox; the workspace when absent. */
  readonly cwd?: string;
  /** Extra environment variables. Values never go on a command line. */
  readonly env?: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
}

/** Output as it arrives, decoded as UTF-8. */
export interface ExecSink {
  stdout(chunk: string): void;
  stderr(chunk: string): void;
}

export interface ExecResult {
  /** null when the command was ended (abort or timeout). */
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly aborted: boolean;
}

export interface SandboxEntry {
  readonly name: string;
  readonly kind: "file" | "dir";
  readonly size: number;
}

/**
 * Files in the workspace. Paths are relative to it with `/` separators ("" is the workspace itself); a path that
 * leaves it is refused.
 */
export interface SandboxFiles {
  list(h: SandboxHandle, path: string, signal: AbortSignal): Promise<SandboxEntry[]>;
  read(h: SandboxHandle, path: string, signal: AbortSignal): Promise<Uint8Array>;
  /** Writes the file, making its folders. */
  write(h: SandboxHandle, path: string, data: Uint8Array, signal: AbortSignal): Promise<void>;
  /** Copies a host folder's contents into the workspace, over what is there. */
  importWorkspace(h: SandboxHandle, fromDir: string, signal: AbortSignal): Promise<void>;
  /** Copies the workspace's contents into a host folder, over what is there. */
  exportWorkspace(h: SandboxHandle, toDir: string, signal: AbortSignal): Promise<void>;
}

/**
 * Where a desktop's VNC WebSocket is: a port on this host (a container), or a cloud sandbox's URL with the headers it
 * needs (#170, E2B's traffic token). The headers are secrets: only the screen gateway's upstream socket sees them.
 */
export type DesktopEndpoint =
  | { port: number; password: string }
  | { url: string; headers: Readonly<Record<string, string>>; password: string };

/** The sandbox's screen. Observe and act come with the shared desktop (7-11). */
export interface SandboxDesktop {
  /** Wakes the computer (and its desktop) and says where its VNC WebSocket is, and its password. */
  liveSession(h: SandboxHandle, signal: AbortSignal): Promise<DesktopEndpoint>;
}

/** Where the page is now. */
export interface PageLocation {
  url: string;
  title: string;
}

/** A page as the model reads it: its text, and the elements it can act on by ref. */
export interface PageSnapshot extends PageLocation {
  text: string;
  elements: { ref: number; role: string; name: string; value?: string }[];
}

export type PageAction = { ref: number; action: "click" | "type" | "press" | "select"; text?: string };

/** The sandbox's Chromium, driven over DevTools inside the sandbox (#169). */
export interface SandboxPageBrowser {
  navigate(h: SandboxHandle, url: string, signal: AbortSignal): Promise<PageLocation>;
  snapshot(h: SandboxHandle, signal: AbortSignal): Promise<PageSnapshot>;
  act(h: SandboxHandle, act: PageAction, signal: AbortSignal): Promise<PageLocation>;
}

export interface SandboxProvider {
  readonly id: SandboxProviderId;
  /** Creates the bot's computer, or reconnects to it (waking it if it sleeps). */
  ensure(botId: string, signal: AbortSignal): Promise<SandboxHandle>;
  /** Stops it; the workspace is kept and the next `ensure` wakes it. */
  stop(h: SandboxHandle, signal: AbortSignal): Promise<void>;
  /** Deletes it and its workspace. */
  destroy(h: SandboxHandle, signal: AbortSignal): Promise<void>;
  /** Runs a command, streaming its output to `out`; `signal` ends it, and everything it started. */
  exec(h: SandboxHandle, req: ExecRequest, out: ExecSink, signal: AbortSignal): Promise<ExecResult>;
  readonly files: SandboxFiles;
  readonly desktop?: SandboxDesktop;
  readonly pageBrowser?: SandboxPageBrowser;
}
