// The one interface every messaging app's adapter implements (#318), and the errors adapters throw to steer the core.
import type { Bridge, BridgeEvent, BridgeFile, BridgeKind, BridgeLimits, MessageRef, OutMessage } from "../types.ts";

/**
 * A live connection to one app for one bridge. Adapters only turn the app's traffic into `BridgeEvent`s and
 * `OutMessage`s into the app's calls; the core does dedupe, the allow list, links, retries and pacing.
 */
export interface BridgeAdapter {
  readonly limits: BridgeLimits;
  /**
   * Holds one connection open, handing each event to `onEvent` (a "ready" event once it's up). Resolves when the
   * app closed the connection, rejects when it failed; either way the core connects again after a backoff. Must
   * return promptly once `signal` fires. Throw `BridgeAuthError` when the credentials are refused (no retry), and
   * `RetryAfterError` when the app says when to come back.
   */
  connect(signal: AbortSignal, onEvent: (event: BridgeEvent) => void): Promise<void>;
  /** Posts a message; throws `RetryAfterError` on a rate limit. */
  send(chatId: string, message: OutMessage, signal: AbortSignal): Promise<MessageRef>;
  /** Replaces a posted message's text and buttons; throws `RetryAfterError` on a rate limit. */
  edit(ref: MessageRef, message: OutMessage, signal: AbortSignal): Promise<void>;
  /**
   * Fetches an inbound message's file through the app's file API (#320). Optional: without it, files sent to the
   * bot are refused with a reply. The core checks the size against `limits.fileBytes` before asking.
   */
  download?(file: BridgeFile, signal: AbortSignal): Promise<Uint8Array>;
}

/** Makes adapters of one kind, and checks credentials before a bridge is saved. */
export interface AdapterFactory {
  kind: BridgeKind;
  /** The secrets a bridge of this kind needs, by name ("botToken", "appToken"…). */
  secretNames: readonly string[];
  /**
   * Checks the credentials with the app. Resolves with who the app says the bridge is ("@smarty_bot"); throws
   * `BridgeAuthError` when they're refused, `BridgeError` for anything else the user should read.
   */
  check(secrets: Readonly<Record<string, string>>, signal: AbortSignal): Promise<{ account: string }>;
  create(bridge: Bridge, secrets: Readonly<Record<string, string>>): BridgeAdapter;
}

/** A problem the user should read, in plain words. Never holds a token. */
export class BridgeError extends Error {}

/** The app refused the credentials: the bridge stops until they're checked again. */
export class BridgeAuthError extends BridgeError {}

/** The app asked to wait (HTTP 429, a gateway rate-limit message) before the next call. */
export class RetryAfterError extends BridgeError {
  readonly retryAfterMs: number;

  constructor(retryAfterMs: number, message = "The app asked to slow down.") {
    super(message);
    this.retryAfterMs = Math.max(0, retryAfterMs);
  }
}
