// Keeps the app's update status (#134) and decides when to check, apart from Electron so it can be tested: the
// updater's events become statuses, and every change goes to the windows.
import type { UpdateStatus } from "../../../packages/contracts/src/updates.ts";

/** What the updater reports while it checks, downloads and finishes. */
export type UpdaterEvent =
  | { kind: "checking" }
  /** A newer version is out; on Windows and Linux it starts downloading at once. */
  | { kind: "found"; version: string }
  | { kind: "progress"; percent: number }
  | { kind: "downloaded"; version: string }
  /** macOS: a newer release is out at `url`, to download by hand. */
  | { kind: "out"; version: string; url: string }
  | { kind: "none" }
  | { kind: "error"; error: unknown };

export interface UpdateDeps {
  /** Starts a check. The updater reports through `event`; a rejection counts as a failure too. */
  check(): Promise<void>;
  /** Installs a downloaded update and reopens the app, or opens the release page on macOS. */
  install(status: UpdateStatus): void;
  /** Every change of status. */
  onStatus(status: UpdateStatus): void;
  /** An update finished downloading (once per version). */
  onReady(version: string): void;
  /** Runs `fn` every `ms`; returns a function that stops it. */
  every(ms: number, fn: () => void): () => void;
  now(): number;
  warn(message: string, err: unknown): void;
}

export class UpdateController {
  #status: UpdateStatus;
  #stopTimer: (() => void) | undefined;
  #announced: string | undefined;
  #installing = false;
  readonly #deps: UpdateDeps;
  readonly #everyMs: number;

  constructor(deps: UpdateDeps, initial: UpdateStatus, everyMs: number) {
    this.#deps = deps;
    this.#status = initial;
    this.#everyMs = everyMs;
  }

  get status(): UpdateStatus {
    return this.#status;
  }

  /** Automatic updates on: check now and every few hours. Off: only when asked. */
  setAuto(auto: boolean): void {
    if (this.#status.state === "off") return;
    if (!auto) {
      this.#stopTimer?.();
      this.#stopTimer = undefined;
      return;
    }
    if (this.#stopTimer) return;
    this.#stopTimer = this.#deps.every(this.#everyMs, () => void this.check());
    void this.check();
  }

  /** Runs a check unless one is already going, an update is downloading or ready, or updates are off. */
  async check(): Promise<void> {
    const s = this.#status.state;
    if (s === "off" || s === "checking" || s === "downloading" || s === "ready") return;
    // A release already found (macOS) stays on show while it's checked again: its buttons mustn't vanish meanwhile.
    if (s !== "available") this.#set({ state: "checking" });
    try {
      await this.#deps.check();
    } catch (err) {
      this.event({ kind: "error", error: err });
    }
  }

  /**
   * Restart to install, or open the release page. False when there's nothing to install (the status moved on), so
   * the app can say so. A second Restart while the first is under way does nothing more.
   */
  install(): boolean {
    const s = this.#status;
    if (s.state !== "ready" && s.state !== "available") return false;
    if (s.state === "ready") {
      if (this.#installing) return true;
      this.#installing = true;
    }
    this.#deps.install(s);
    return true;
  }

  event(e: UpdaterEvent): void {
    const s = this.#status;
    if (s.state === "off") return;
    switch (e.kind) {
      case "checking":
        if (s.state !== "ready" && s.state !== "downloading" && s.state !== "available")
          this.#set({ state: "checking" });
        return;
      case "found":
        if (s.state !== "ready") this.#set({ state: "downloading", version: e.version, percent: 0 });
        return;
      case "progress":
        if (s.state === "downloading") this.#set({ ...s, percent: e.percent });
        return;
      case "downloaded":
        this.#set({ state: "ready", version: e.version });
        if (this.#announced !== e.version) {
          this.#announced = e.version;
          this.#deps.onReady(e.version);
        }
        return;
      case "out":
        this.#set({ state: "available", version: e.version, url: e.url });
        return;
      case "none":
        if (s.state !== "ready") this.#set({ state: "current", checkedAt: this.#deps.now() });
        return;
      case "error":
        // The updater reports a failed check both as an event and as a rejection: say it once.
        if (s.state === "failed") return;
        this.#deps.warn("Couldn't check for updates; trying again later.", e.error);
        // A failed check doesn't undo an update that's already downloaded.
        if (s.state !== "ready" && s.state !== "available") this.#set({ state: "failed", checkedAt: this.#deps.now() });
        return;
    }
  }

  #set(next: UpdateStatus): void {
    this.#status = next;
    this.#deps.onStatus(next);
  }
}
