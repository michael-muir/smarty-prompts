// The FCM sender (#177): Firebase Cloud Messaging HTTP v1 with a service account. Off until one is saved.
import { createPrivateKey, sign } from "node:crypto";
import { b64url, isRecord, type PushPayload, type PushSender, SEND_TIMEOUT_MS, type SendResult, str } from "./types.ts";

export const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";

export interface FcmCredentials {
  projectId: string;
  clientEmail: string;
  privateKey: string;
  tokenUri: string;
}

/** Reads the service account JSON as Google issues it. */
export function parseFcmCredentials(raw: string | undefined): FcmCredentials | undefined {
  if (!raw) return undefined;
  try {
    const v: unknown = JSON.parse(raw);
    if (!isRecord(v)) return undefined;
    const c = {
      projectId: str(v.project_id),
      clientEmail: str(v.client_email),
      privateKey: str(v.private_key),
      tokenUri: str(v.token_uri) || "https://oauth2.googleapis.com/token",
    };
    if (!/^[a-z0-9-]{1,64}$/.test(c.projectId) || !c.clientEmail.includes("@") || !/^https?:\/\//.test(c.tokenUri)) {
      return undefined;
    }
    createPrivateKey(c.privateKey);
    return c;
  } catch {
    return undefined;
  }
}

/** The OAuth assertion: RS256, {iss, scope, aud, iat, exp}. */
export function fcmAssertion(c: FcmCredentials, nowSeconds: number): string {
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(
    JSON.stringify({ iss: c.clientEmail, scope: FCM_SCOPE, aud: c.tokenUri, iat: nowSeconds, exp: nowSeconds + 3600 }),
  );
  const signature = sign("sha256", Buffer.from(`${head}.${claims}`), createPrivateKey(c.privateKey));
  return `${head}.${claims}.${b64url(signature)}`;
}

export const parseToken = (body: unknown): { token: string; seconds: number } => ({
  token: isRecord(body) ? str(body.access_token) : "",
  seconds: isRecord(body) && typeof body.expires_in === "number" ? body.expires_in : 3600,
});

export const parseSent = (body: unknown): string => (isRecord(body) ? str(body.name) : "");

/** FCM's error: its status and, when given, the FCM error code. */
export function parseFcmError(body: unknown): { status: string; code: string } {
  const error = isRecord(body) && isRecord(body.error) ? body.error : {};
  const details = Array.isArray(error.details) ? error.details.filter(isRecord) : [];
  const fcm = details.find((d) => str(d["@type"]).endsWith("FcmError"));
  return { status: str(error.status), code: fcm ? str(fcm.errorCode) : "" };
}

export interface FcmOptions {
  credentials: () => string | undefined;
  /** Overrides https://fcm.googleapis.com (the emulator). */
  origin?: string;
  now?: () => number;
}

export function fcmSender(opts: FcmOptions): PushSender {
  let access: { value: string; until: number; who: string } | undefined;
  const now = opts.now ?? Date.now;
  const origin = (opts.origin ?? "https://fcm.googleapis.com").replace(/\/+$/, "");
  return {
    kind: "fcm",
    enabled: () => parseFcmCredentials(opts.credentials()) !== undefined,
    async send(target: string, payload: PushPayload, signal: AbortSignal): Promise<SendResult> {
      const c = parseFcmCredentials(opts.credentials());
      if (!c) return { ok: false, gone: false, error: "FCM isn't set up." };
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(SEND_TIMEOUT_MS)]);
      if (!access || access.who !== c.clientEmail || access.until <= now()) {
        const res = await fetch(c.tokenUri, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
            assertion: fcmAssertion(c, Math.floor(now() / 1000)),
          }),
          signal: timeout,
        });
        const t = parseToken(await res.json().catch(() => null));
        if (!res.ok || !t.token) return { ok: false, gone: false, error: `FCM sign-in failed (HTTP ${res.status}).` };
        access = { value: t.token, until: now() + Math.max(0, t.seconds - 60) * 1000, who: c.clientEmail };
      }
      const data: Record<string, string> = { event: payload.event, botId: payload.botId };
      if (payload.entryId) data.entryId = payload.entryId;
      if (payload.runId) data.runId = payload.runId;
      if (payload.proposalId) data.proposalId = payload.proposalId;
      const res = await fetch(`${origin}/v1/projects/${encodeURIComponent(c.projectId)}/messages:send`, {
        method: "POST",
        headers: { authorization: `Bearer ${access.value}`, "content-type": "application/json" },
        body: JSON.stringify({ message: { token: target, data, android: { priority: "high" } } }),
        signal: timeout,
      });
      const body: unknown = await res.json().catch(() => null);
      if (res.ok) return { ok: true };
      const e = parseFcmError(body);
      return {
        ok: false,
        gone: res.status === 404 || e.code === "UNREGISTERED",
        error: `FCM ${res.status} ${e.code || e.status}`.trim(),
      };
    },
  };
}
