// Push notifications (#177): the payload (ids only), the sender contract, and small helpers the senders share.

export const PUSH_EVENTS = ["approval", "question", "run_finished", "routine_result", "proposal"] as const;
export type PushEvent = (typeof PUSH_EVENTS)[number];

/** Only ids: the app fetches what to show, so no content passes through a push service. */
export interface PushPayload {
  event: PushEvent;
  botId: string;
  entryId?: string;
  runId?: string;
  /** A decided proposal on a team bot (#399). */
  proposalId?: string;
}

export const PUSH_KINDS = ["ntfy", "apns", "fcm"] as const;
export type PushKind = (typeof PUSH_KINDS)[number];

export type SendResult = { ok: true } | { ok: false; gone: boolean; error: string };

export interface PushSender {
  readonly kind: PushKind;
  /** Configured and allowed to send (APNs and FCM are off until their credentials are saved). */
  enabled(): boolean;
  send(target: string, payload: PushPayload, signal: AbortSignal): Promise<SendResult>;
}

/** Where push credentials live in the secret store. */
export const APNS_SECRET = "push:apns";
export const FCM_SECRET = "push:fcm";

export const SEND_TIMEOUT_MS = 10_000;

export type Json = Record<string, unknown>;
export const isRecord = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
export const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** Base64url without padding, for JWTs. */
export const b64url = (data: Buffer | string) => Buffer.from(data).toString("base64url");
