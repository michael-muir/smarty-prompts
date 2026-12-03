// What an app shell (desktop, web, mobile) gives the UI. packages/ui reaches the gateway and the device only
// through this, so each shell supplies one implementation.
import type { CallName, CallResult, Calls, ConnectionInfo, StreamEvent } from "./gateway-calls.ts";
import type { AppSettings } from "./settings.ts";
import type { UpdateStatus } from "./updates.ts";

/** The gateway as the UI sees it: named calls and streams. The shell holds the address and the token. */
export interface GatewayPort {
  call<K extends CallName>(name: K, ...args: Calls[K]["args"]): Promise<CallResult<Calls[K]["result"]>>;
  /** The same, stopped when `signal` fires: the request ends and the gateway's work for it stops. */
  callAbortable?<K extends CallName>(
    signal: AbortSignal,
    name: K,
    ...args: Calls[K]["args"]
  ): Promise<CallResult<Calls[K]["result"]>>;
  connection(): Promise<ConnectionInfo>;
  /** Streams a bot's transcript from after `since`. Returns a function that stops it. */
  subscribe(botId: string, since: number, onEvent: (event: StreamEvent) => void): () => void;
  /** Streams a group chat's entries, as subscribe does a bot's. */
  subscribeRoom(roomId: string, since: number, onEvent: (event: StreamEvent) => void): () => void;
  /** Streams which bots are running: a snapshot now and on every change. Returns a function that stops it. */
  activity(onEvent: (event: StreamEvent) => void): () => void;
}

/** The app's own settings on this device: theme, onboarding and the like. */
export interface LocalSettingsStore {
  get(): Promise<AppSettings>;
  /** Saves a change and returns the full settings; rejects if the change isn't valid. */
  set(patch: Partial<AppSettings>): Promise<AppSettings>;
  onChange(listener: (settings: AppSettings) => void): () => void;
  /** Something outside the UI (a menu, a notice) asked to open Settings, on the updates page or the first. */
  onOpen(listener: (page?: "updates") => void): () => void;
}

/** App updates, where the shell installs them itself (desktop). */
export interface UpdateControls {
  get(): Promise<UpdateStatus>;
  /** Runs a check; its progress comes through onStatus. */
  check(): Promise<void>;
  /** Restarts to install a downloaded update, or opens the release page. False when there's none to install. */
  install(): Promise<boolean>;
  onStatus(listener: (status: UpdateStatus) => void): () => void;
}

/** How this device reaches its bots (issue 161): this computer's gateway, or a server's. */
export type WhereChoice =
  | { kind: "local" }
  | { kind: "sign-in"; url: string; name: string; password: string }
  | { kind: "code"; url: string; code: string }
  /** An invite link (#286): a new account on the server's team. */
  | { kind: "join"; url: string; token: string; name: string; password: string };

/** Choosing where the bots run, where the app can run them itself (desktop). The app restarts on success. */
export interface WhereControls {
  choose(choice: WhereChoice): Promise<{ ok: true } | { ok: false; error: string }>;
}

/** The window around the UI, where there is one (desktop). */
export interface WindowControls {
  /** The window going into full screen or out of it. Returns a function that stops listening. */
  onFullScreen(listener: (fullScreen: boolean) => void): () => void;
}

/** A recording under way (#36). */
export interface AudioRecording {
  /** Ends it and gives the audio, ready for the gateway (WAV). */
  stop(): Promise<{ data: Uint8Array; mimeType: string }>;
  /** Ends it and drops the audio. */
  cancel(): void;
}

/** The device's microphone and speakers, for voice chat (#36). */
export interface AudioControls {
  /** Starts recording from the microphone; rejects when the person (or the device) says no. */
  record(): Promise<AudioRecording>;
  play(data: Uint8Array, mimeType: string): { done: Promise<void>; stop(): void };
}

/** A screen recording's frames, sampled evenly (#261). */
export interface ScreenFrames {
  frames: Uint8Array[];
  mimeType: "image/jpeg";
  /** How long the recording ran. */
  seconds: number;
  /** Why the recording ended before Stop (a capture failed), when it did. */
  cutShort?: string;
}

/** A screen recording under way (#261). Its files stay on the device until discard(). */
export interface ScreenRecording {
  /** Stop pressed on the on-screen indicator (or the time limit reached). Returns a function that stops listening. */
  onStopped(listener: () => void): () => void;
  /** Ends it and gives the sampled frames. */
  stop(): Promise<ScreenFrames>;
  /** Ends it if need be and deletes its files: after the skill is saved, or the draft discarded. */
  discard(): Promise<void>;
}

export interface Platform {
  readonly kind: "desktop" | "web" | "mobile";
  readonly gateway: GatewayPort;
  /** The running app's version ("0.1.0-rc.2"). */
  version(): Promise<string>;
  /** The UI is up and listed the bots (the desktop smoke test waits for this). */
  ready(botCount: number): void;
  readonly settings: LocalSettingsStore;
  readonly updates?: UpdateControls;
  readonly window?: WindowControls;
  readonly where?: WhereControls;
  /** Mic and playback for voice chat, where the shell has them (#36). */
  readonly audio?: AudioControls;
  /** Records the screen to teach a task (#261), where the shell can (desktop). Rejects when it can't. */
  recordScreen?(): Promise<ScreenRecording>;
  /** Reads a QR code with the camera (mobile, for pairing); undefined when the person cancels. */
  scanCode?(): Promise<string | undefined>;
  /** A notification or a link asks to open a chat, at an entry (issue 177). Returns a function that stops listening. */
  onOpenChat?(listener: (botId: string, entryId?: string) => void): () => void;
  /** Push on this device (issue 177): on, off, or no distributor app to deliver it (Android). */
  readonly push?: { status(): Promise<"on" | "no-distributor" | "off"> };
}
