// Signing in with the person's own OAuth app (#289, #290): OAuth 2.0 authorization code with PKCE (S256), the token
// exchange and refresh. Pure HTTP over fetch; where tokens are kept is the store's job.
import { createHash, randomBytes } from "node:crypto";

export interface OAuthEndpoints {
  authorize: string;
  token: string;
}

/** The person's app registration. Google's desktop clients come with a secret (not secret in practice); Microsoft's public clients have none. */
export interface OAuthClient {
  clientId: string;
  clientSecret?: string;
}

export interface SavedTokens {
  accessToken: string;
  refreshToken?: string;
  /** Milliseconds since the epoch. */
  expiresAt: number;
  scope?: string;
}

/** Refresh this long before the access token runs out. */
export const EXPIRY_MARGIN_MS = 60_000;

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

export function authorizeUrl(
  ep: OAuthEndpoints,
  o: {
    clientId: string;
    redirect: string;
    scopes: readonly string[];
    state: string;
    challenge: string;
    extra?: Record<string, string>;
  },
): string {
  const url = new URL(ep.authorize);
  const params: Record<string, string> = {
    client_id: o.clientId,
    redirect_uri: o.redirect,
    response_type: "code",
    scope: o.scopes.join(" "),
    state: o.state,
    code_challenge: o.challenge,
    code_challenge_method: "S256",
    ...o.extra,
  };
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return url.toString();
}

/** The token endpoint's answer as SavedTokens; `previous` keeps a refresh token the answer leaves out. */
function toTokens(body: unknown, now: number, previous?: SavedTokens): SavedTokens {
  if (typeof body !== "object" || body === null) throw new Error("The sign-in service sent no tokens.");
  const b = body as Record<string, unknown>;
  if (typeof b.access_token !== "string" || !b.access_token) {
    const why = typeof b.error_description === "string" ? b.error_description : b.error;
    throw new Error(`The sign-in service refused: ${typeof why === "string" ? why.slice(0, 200) : "no access token"}`);
  }
  const expiresIn = typeof b.expires_in === "number" ? b.expires_in : Number(b.expires_in) || 3600;
  const refresh = typeof b.refresh_token === "string" && b.refresh_token ? b.refresh_token : previous?.refreshToken;
  const scope = typeof b.scope === "string" ? b.scope : previous?.scope;
  return {
    accessToken: b.access_token,
    ...(refresh ? { refreshToken: refresh } : {}),
    expiresAt: now + expiresIn * 1000,
    ...(scope ? { scope } : {}),
  };
}

async function tokenRequest(
  ep: OAuthEndpoints,
  client: OAuthClient,
  form: Record<string, string>,
  signal: AbortSignal,
): Promise<unknown> {
  const body = new URLSearchParams({ client_id: client.clientId, ...form });
  if (client.clientSecret) body.set("client_secret", client.clientSecret);
  const res = await fetch(ep.token, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body,
    signal,
  });
  const text = await res.text();
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(`The sign-in service answered ${res.status} without JSON.`);
  }
}

export async function exchangeCode(
  ep: OAuthEndpoints,
  client: OAuthClient,
  o: { code: string; verifier: string; redirect: string },
  signal: AbortSignal,
  now = Date.now(),
): Promise<SavedTokens> {
  const body = await tokenRequest(
    ep,
    client,
    { grant_type: "authorization_code", code: o.code, code_verifier: o.verifier, redirect_uri: o.redirect },
    signal,
  );
  return toTokens(body, now);
}

export async function refreshTokens(
  ep: OAuthEndpoints,
  client: OAuthClient,
  tokens: SavedTokens,
  signal: AbortSignal,
  now = Date.now(),
): Promise<SavedTokens> {
  if (!tokens.refreshToken) throw new Error("The sign-in has run out. Sign in again in Settings › Connected apps.");
  const body = await tokenRequest(
    ep,
    client,
    { grant_type: "refresh_token", refresh_token: tokens.refreshToken },
    signal,
  );
  return toTokens(body, now, tokens);
}

/** A device-code sign-in (RFC 8628, #306) as the service started it: the code the person types, and where. */
export interface DeviceCode {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  /** Milliseconds since the epoch. */
  expiresAt: number;
  /** Seconds between polls. */
  interval: number;
}

export async function startDeviceCode(
  deviceEndpoint: string,
  client: OAuthClient,
  scopes: readonly string[],
  signal: AbortSignal,
  now = Date.now(),
): Promise<DeviceCode> {
  const res = await fetch(deviceEndpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({ client_id: client.clientId, scope: scopes.join(" ") }),
    signal,
  });
  const text = await res.text();
  let b: Record<string, unknown>;
  try {
    const parsed = JSON.parse(text) as unknown;
    b = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    throw new Error(`The sign-in service answered ${res.status} without JSON.`);
  }
  if (typeof b.device_code !== "string" || typeof b.user_code !== "string") {
    const why = typeof b.error_description === "string" ? b.error_description : b.error;
    throw new Error(`The sign-in service refused: ${typeof why === "string" ? why.slice(0, 200) : "no code"}`);
  }
  const uri = typeof b.verification_uri === "string" ? b.verification_uri : b.verification_url;
  if (typeof uri !== "string" || !/^https?:\/\//.test(uri)) throw new Error("The sign-in service sent no address.");
  return {
    deviceCode: b.device_code,
    userCode: b.user_code,
    verificationUri: uri,
    expiresAt: now + (Number(b.expires_in) || 900) * 1000,
    interval: Math.max(1, Number(b.interval) || 5),
  };
}

/** One poll of the token endpoint: tokens, or "pending" / "slow_down" while the person hasn't finished. */
export async function pollDeviceCode(
  ep: OAuthEndpoints,
  client: OAuthClient,
  deviceCode: string,
  signal: AbortSignal,
  now = Date.now(),
): Promise<SavedTokens | "pending" | "slow_down"> {
  const body = await tokenRequest(
    ep,
    client,
    { grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: deviceCode },
    signal,
  );
  const err = typeof body === "object" && body !== null ? (body as Record<string, unknown>).error : undefined;
  if (err === "authorization_pending") return "pending";
  if (err === "slow_down") return "slow_down";
  return toTokens(body, now);
}
