// The one interface every messaging app's adapter implements (#318, #351), and the errors adapters throw to steer the
// core.
import type {
  Bridge,
  BridgeEvent,
  BridgeField,
  BridgeFile,
  BridgeKind,
  BridgeLimits,
  ChatInfo,
  IgnoredMail,
  MessageRef,
  OutMessage,
  WebhookAnswer,
  WebhookRequest,
} from "../types.ts";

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
   * `RetryAfterError` when the app says when to come back. A webhook app's connection is "open" while it waits for
   * `signal`; its traffic arrives through `webhook`.
   */
  connect(signal: AbortSignal, onEvent: (event: BridgeEvent) => void): Promise<void>;
  /**
   * Posts a message; throws `RetryAfterError` on a rate limit, and `WindowClosedError` when the app won't take a
   * free-form message in that chat now (#351): the core then holds it until the chat writes again.
   */
  send(chatId: string, message: OutMessage, signal: AbortSignal): Promise<MessageRef>;
  /** Replaces a posted message's text and buttons; throws `RetryAfterError` on a rate limit. */
  edit(ref: MessageRef, message: OutMessage, signal: AbortSignal): Promise<void>;
  /**
   * Fetches an inbound message's file through the app's file API (#320). Optional: without it, files sent to the
   * bot are refused with a reply. The core checks the size against `limits.fileBytes` before asking.
   */
  download?(file: BridgeFile, signal: AbortSignal): Promise<Uint8Array>;
  /**
   * What the app calls a chat, and whether it's encrypted (#351). Optional; the core caches the answer for 24 hours
   * per bridge and retries a failure at most hourly, so it may be slow. Throw on failure (a missing scope too):
   * the chat then shows its ID.
   */
  chatInfo?(chatId: string, signal: AbortSignal): Promise<ChatInfo>;
  /**
   * Tells a chat whose window is closed that a reply is waiting (#351), for example with an approved template. Called
   * once per closed window, after the first `send` that threw `WindowClosedError`. Throw a `BridgeError` to say why
   * it can't (no template set): the core shows that as the bridge's notice.
   */
  windowNotice?(chatId: string, signal: AbortSignal): Promise<void>;
  /**
   * A request to `/bridges/:id/:kind/webhook` (#351), handed over raw while the bridge is connected (503 otherwise).
   * The adapter checks the request's authenticity itself (a signature, a JWT) before reading anything.
   */
  webhook?(req: WebhookRequest): Promise<WebhookAnswer>;
}

/** What the core gives an adapter besides its bridge and secrets (#351). */
export interface AdapterHost {
  /**
   * A small JSON value kept for this bridge across restarts (a sync cursor, each chat's last inbound time). Removed
   * with the bridge. `set` writes it at once; keep it small, it's rewritten whole.
   */
  state: { get(): unknown; set(value: unknown): void };
  /** GATEWAY_PUBLIC_URL, without a trailing slash; undefined when not set. */
  publicUrl: string | undefined;
  /** The bridge as saved now (#386): its allow list may have changed since the adapter was made. */
  bridge?(): Bridge | undefined;
  /** Notes an email the adapter ignored (#386), for the bridge's status. */
  ignored?(mail: IgnoredMail): void;
}

/** Makes adapters of one kind, and checks credentials before a bridge is saved. */
export interface AdapterFactory {
  kind: BridgeKind;
  /** The secrets a bridge of this kind needs, by name ("botToken", "appToken"…). */
  secretNames: readonly string[];
  /**
   * The add form's fields (#351): secrets and plain settings, in order. Optional: without it, each of
   * `secretNames` is a required secret. A secret field here must also be in `secretNames` when it's required.
   */
  fields?: readonly BridgeField[];
  /** It receives at `/bridges/:id/:kind/webhook` (#351); bridge views then carry their `webhookUrl`. */
  webhook?: boolean;
  /** A PNG QR code to link the account from a phone (#357; Signal), from the settings being added. */
  linkQr?(config: Readonly<Record<string, string>>, signal: AbortSignal): Promise<Uint8Array>;
  /**
   * Checks the credentials with the app. Resolves with who the app says the bridge is ("@smarty_bot"); throws
   * `BridgeAuthError` when they're refused, `BridgeError` for anything else the user should read. `config` holds the
   * plain settings (#351), defaults filled in. `ownerId` is who adds or owns the bridge (null in local mode), for
   * kinds that use the owner's own things (#384: a mailbox).
   */
  check(
    secrets: Readonly<Record<string, string>>,
    signal: AbortSignal,
    config?: Readonly<Record<string, string>>,
    ownerId?: string | null,
  ): Promise<{ account: string }>;
  create(bridge: Bridge, secrets: Readonly<Record<string, string>>, host?: AdapterHost): BridgeAdapter;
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

/**
 * The app won't take a free-form message in this chat now (#351), for example outside WhatsApp's 24-hour window. The
 * core holds the message, asks the adapter's `windowNotice` once, and sends it after the chat's next inbound message.
 */
export class WindowClosedError extends BridgeError {
  constructor(message = "This chat can't get messages until the person writes again.") {
    super(message);
  }
}

/** The fields a factory asks for: its declared ones, else each secret name as a required secret. */
export function fieldsOf(f: AdapterFactory): BridgeField[] {
  if (f.fields) return [...f.fields];
  return f.secretNames.map((name) => ({ name, label: name, secret: true, required: true }));
}
