// The ntfy / UnifiedPush sender (#177): the device's endpoint URL gets the JSON payload as the message body.
// On by default, since nothing is sent until a device registers an endpoint; self-hostable.
import { isRecord, type PushPayload, type PushSender, SEND_TIMEOUT_MS, type SendResult, str } from "./types.ts";

/** An endpoint the gateway will post to: https, or http on loopback (a local server). */
export function endpointProblem(target: string): string | undefined {
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return "The push endpoint must be a URL.";
  }
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    return "The push endpoint must use https (or http on this computer).";
  }
  if (url.username || url.password) return "The push endpoint can't hold a user name or password.";
  return undefined;
}

/** ntfy's answer to a publish: the message id, when it gave one. */
export const parseNtfy = (body: unknown): string => (isRecord(body) ? str(body.id) : "");

export const ntfySender: PushSender = {
  kind: "ntfy",
  enabled: () => true,
  async send(target: string, payload: PushPayload, signal: AbortSignal): Promise<SendResult> {
    const problem = endpointProblem(target);
    if (problem) return { ok: false, gone: true, error: problem };
    const res = await fetch(target, {
      method: "POST",
      headers: { "content-type": "application/json", priority: payload.event === "approval" ? "high" : "default" },
      body: JSON.stringify(payload),
      signal: AbortSignal.any([signal, AbortSignal.timeout(SEND_TIMEOUT_MS)]),
    });
    await res.body?.cancel();
    if (res.ok) return { ok: true };
    // UnifiedPush: 404 and 410 mean the endpoint is gone.
    return { ok: false, gone: res.status === 404 || res.status === 410, error: `HTTP ${res.status}` };
  },
};
