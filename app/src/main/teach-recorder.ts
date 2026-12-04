// Teach a task (#261): records the screen once a second to a temp folder, with an on-screen indicator, and gives
// back sampled frames. Electron stays at the edges (the capture and the indicator are passed in), so this is tested
// without it.
import { randomBytes } from "node:crypto";
import { readdirSync, rmSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ScreenFrames } from "../../../packages/contracts/src/platform.ts";

/** How many frames go to the model at most. */
export const SAMPLE_FRAMES = 12;
/** A recording stops by itself after this long. */
export const MAX_SECONDS = 600;
/** Every recording's folder starts with this, so ones left by a crash can be found. */
const PREFIX = "smarty-teach-";

export interface TeachIndicator {
  /** Shows "Recording" with a Stop button; `onStop` runs when it's pressed. */
  open(onStop: () => void): void;
  /** Seconds recorded so far. */
  tick(seconds: number): void;
  close(): void;
}

export interface TeachRecorderDeps {
  /** One frame of the screen as JPEG bytes. Rejects when the screen can't be captured. */
  capture(): Promise<Uint8Array>;
  indicator: TeachIndicator;
  /** Where recordings' folders go (the OS temp folder). */
  tempDir: string;
  /** Between frames; one second outside tests. */
  intervalMs?: number;
  /** Told when the recording ends without the app asking (Stop on the indicator, the time limit, a failure). */
  onStopped(): void;
}

/** Up to `max` indexes spread evenly over `count` frames, always with the first and the last. */
export function sampleIndexes(count: number, max: number): number[] {
  if (count <= 0 || max <= 0) return [];
  if (count <= max) return Array.from({ length: count }, (_, i) => i);
  if (max === 1) return [count - 1];
  return Array.from({ length: max }, (_, i) => Math.round((i * (count - 1)) / (max - 1)));
}

const frameName = (i: number) => `frame-${String(i + 1).padStart(4, "0")}.jpg`;

/** Deletes recordings' folders a crash or a hard exit left in `tempDir`. */
export function removeLeftovers(tempDir: string): void {
  try {
    for (const name of readdirSync(tempDir)) {
      if (name.startsWith(PREFIX)) rmSync(join(tempDir, name), { recursive: true, force: true });
    }
  } catch (err) {
    console.error("teach recording: couldn't remove old recordings", err);
  }
}

export class TeachRecorder {
  private readonly deps: TeachRecorderDeps;
  private folder: string | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  private count = 0;
  private startedAt = 0;
  private endedAt = 0;
  private failure: string | undefined;
  /** Bumped by every start and discard, so a start overtaken while it waits gives up and cleans up after itself. */
  private generation = 0;
  /** The frame being written, so stop() waits for it. */
  private writing: Promise<void> = Promise.resolve();

  constructor(deps: TeachRecorderDeps) {
    this.deps = deps;
  }

  get recording(): boolean {
    return this.timer !== undefined;
  }

  /** Starts a recording (dropping any earlier one). Rejects when the first frame can't be captured. */
  async start(): Promise<void> {
    await this.discard();
    const generation = ++this.generation;
    const folder = join(this.deps.tempDir, `${PREFIX}${randomBytes(6).toString("hex")}`);
    const overtaken = async () => {
      await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      return new Error("The recording was stopped before it started.");
    };
    await mkdir(folder, { recursive: true });
    if (generation !== this.generation) throw await overtaken();
    this.folder = folder;
    this.count = 0;
    this.failure = undefined;
    try {
      await this.frame(folder, generation);
    } catch (err) {
      // A stop or a newer start that came in while the first frame was written wins: its folder may already be
      // gone, so the write's error (EINVAL, ENOENT) is a symptom of the stop, not of screen recording.
      if (generation !== this.generation) throw await overtaken();
      await this.discard();
      throw new Error(captureMessage(err));
    }
    if (generation !== this.generation) throw await overtaken();
    this.startedAt = Date.now();
    this.endedAt = 0;
    this.timer = setInterval(() => {
      this.writing = this.writing.then(() => this.next(folder));
    }, this.deps.intervalMs ?? 1000);
    this.deps.indicator.open(() => this.end(true));
  }

  private async frame(folder: string, generation = this.generation): Promise<void> {
    const bytes = await this.deps.capture();
    // Stopped while capturing: don't write into a folder that's being deleted.
    if (generation !== this.generation) return;
    await writeFile(join(folder, frameName(this.count)), bytes);
    this.count += 1;
  }

  private async next(folder: string): Promise<void> {
    if (!this.timer || this.folder !== folder) return;
    try {
      await this.frame(folder);
      this.deps.indicator.tick(Math.round((Date.now() - this.startedAt) / 1000));
      if (this.count >= MAX_SECONDS) this.end(true);
    } catch (err) {
      console.error("teach recording: a frame couldn't be captured", err);
      this.failure = captureMessage(err);
      this.end(true);
    }
  }

  /** Stops capturing and closes the indicator; the files stay. */
  private end(told: boolean): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = undefined;
    this.endedAt = Date.now();
    this.deps.indicator.close();
    if (told) this.deps.onStopped();
  }

  /** Ends the recording and reads the sampled frames. The folder stays until discard(). */
  async stop(): Promise<ScreenFrames> {
    this.end(false);
    await this.writing;
    const folder = this.folder;
    if (!folder) throw new Error("There's no recording to stop.");
    const frames = await Promise.all(
      sampleIndexes(this.count, SAMPLE_FRAMES).map((i) => readFile(join(folder, frameName(i)))),
    );
    const seconds = Math.max(1, Math.round(((this.endedAt || Date.now()) - this.startedAt) / 1000));
    return {
      frames: frames.map((b) => new Uint8Array(b.buffer, b.byteOffset, b.byteLength)),
      mimeType: "image/jpeg",
      seconds,
      // The frames so far are still useful; the person is told why the recording ended early.
      ...(this.failure ? { cutShort: this.failure } : {}),
    };
  }

  /** Ends any recording and deletes its folder (after the skill is saved or the draft discarded). */
  async discard(): Promise<void> {
    this.generation += 1;
    this.end(false);
    await this.writing;
    const folder = this.folder;
    this.folder = undefined;
    this.count = 0;
    if (folder) await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }

  /** The same, at once: for quitting, when there's no time to wait. */
  discardNow(): void {
    this.generation += 1;
    this.end(false);
    const folder = this.folder;
    this.folder = undefined;
    this.count = 0;
    if (!folder) return;
    try {
      rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch (err) {
      console.error("teach recording: couldn't delete the recording", err);
    }
  }
}

function captureMessage(err: unknown): string {
  const detail = err instanceof Error ? err.message : String(err);
  const mac =
    process.platform === "darwin"
      ? " Allow SmartyPrompts in System Settings › Privacy & Security › Screen Recording, then try again."
      : "";
  return `The screen couldn't be recorded (${detail}).${mac}`;
}
