// The APNs sender (#177): Apple's HTTP/2 API with a token (ES256 JWT). Off until APNs credentials are saved.
import { createPrivateKey, sign } from "node:crypto";
import { connect } from "node:http2";
import { b64url, isRecord, type PushPayload, type PushSender, SEND_TIMEOUT_MS, type SendResult, str } from "./types.ts";

export interface ApnsCredentials {
  teamId: string;
  keyId: string;
  /** The .p8 key, PEM. */
  privateKey: string;
  bundleId: string;
  production: boolean;
}

export function parseApnsCredentials(raw: string | undefined): ApnsCredentials | undefined {
  if (!raw) return undefined;
  try {
    const v: unknown = JSON.parse(raw);
    if (!isRecord(v)) return undefined;
    const c = {
      teamId: str(v.teamId),
      keyId: str(v.keyId),
      privateKey: str(v.privateKey),
      bundleId: str(v.bundleId),
      production: v.production === true,
    };
    if (!/^[A-Z0-9]{10}$/.test(c.teamId) || !/^[A-Z0-9]{10}$/.test(c.keyId) || !c.bundleId) return undefined;
    createPrivateKey(c.privateKey);
    return c;
  } catch {
    return undefined;
  }
}

/** The provider token: header {alg: ES256, kid}, claims {iss: team, iat}. */
export function apnsJwt(c: ApnsCredentials, nowSeconds: number): string {
  const head = b64url(JSON.stringify({ alg: "ES256", kid: c.keyId }));
  const claims = b64url(JSON.stringify({ iss: c.teamId, iat: nowSeconds }));
  const signature = sign("sha256", Buffer.from(`${head}.${claims}`), {
    key: createPrivateKey(c.privateKey),
    dsaEncoding: "ieee-p1363",
  });
  return `${head}.${claims}.${b64url(signature)}`;
}

/** Apple's error answer: the reason. */
export const parseApnsError = (body: unknown): string => (isRecord(body) ? str(body.reason) : "");

const GONE = new Set(["Unregistered", "BadDeviceToken", "DeviceTokenNotForTopic"]);

export interface ApnsOptions {
  credentials: () => string | undefined;
  /** Overrides Apple's host (the emulator). */
  origin?: string;
  now?: () => number;
}

export function apnsSender(opts: ApnsOptions): PushSender {
  let token: { value: string; at: number; key: string } | undefined;
  const now = opts.now ?? Date.now;
  return {
    kind: "apns",
    enabled: () => parseApnsCredentials(opts.credentials()) !== undefined,
    async send(target: string, payload: PushPayload, signal: AbortSignal): Promise<SendResult> {
      const c = parseApnsCredentials(opts.credentials());
      if (!c) return { ok: false, gone: false, error: "APNs isn't set up." };
      if (!/^[0-9a-fA-F]{64,200}$/.test(target)) return { ok: false, gone: true, error: "Not an APNs device token." };
      // Apple wants a token renewed at most every hour and at least every 20 minutes' use: renew after 40.
      if (!token || token.key !== c.keyId || now() - token.at > 40 * 60_000) {
        token = { value: apnsJwt(c, Math.floor(now() / 1000)), at: now(), key: c.keyId };
      }
      const origin =
        opts.origin ?? (c.production ? "https://api.push.apple.com" : "https://api.sandbox.push.apple.com");
      const body = JSON.stringify({
        aps: { alert: { "loc-key": `PUSH_${payload.event.toUpperCase()}` }, "mutable-content": 1, sound: "default" },
        event: payload.event,
        botId: payload.botId,
        ...(payload.entryId ? { entryId: payload.entryId } : {}),
        ...(payload.runId ? { runId: payload.runId } : {}),
        ...(payload.proposalId ? { proposalId: payload.proposalId } : {}),
      });
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(SEND_TIMEOUT_MS)]);
      const session = connect(origin);
      try {
        const { status, text } = await new Promise<{ status: number; text: string }>((resolve, reject) => {
          session.on("error", reject);
          const req = session.request(
            {
              ":method": "POST",
              ":path": `/3/device/${target}`,
              authorization: `bearer ${token?.value ?? ""}`,
              "apns-topic": c.bundleId,
              "apns-push-type": "alert",
              "apns-priority": "10",
              "content-type": "application/json",
            },
            { signal: timeout },
          );
          let code = 0;
          const chunks: Buffer[] = [];
          req.on("response", (h) => {
            code = Number(h[":status"] ?? 0);
          });
          req.on("data", (d: Buffer) => chunks.push(d));
          req.on("end", () => resolve({ status: code, text: Buffer.concat(chunks).toString("utf8") }));
          req.on("error", reject);
          req.end(body);
        });
        if (status === 200) return { ok: true };
        let reason = "";
        try {
          reason = parseApnsError(JSON.parse(text));
        } catch {
          // An answer that isn't JSON keeps only its status.
        }
        return { ok: false, gone: status === 410 || GONE.has(reason), error: `APNs ${status} ${reason}`.trim() };
      } finally {
        session.close();
      }
    },
  };
}
