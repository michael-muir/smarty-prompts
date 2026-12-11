// A fake Bot Framework for Teams bridge tests (#325): OpenID metadata and keys with a test signing key, the token
// endpoint, and a Bot Connector that records what the adapter posts.
import { generateKeyPairSync, type KeyObject, sign } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export const TEAMS_APP_ID = "11111111-2222-3333-4444-555555555555";
export const TEAMS_PASSWORD = "teams-password-Qq72-secret";
export const TEAMS_TENANT = "contoso-tenant";
export const TEAMS_SECRETS = { appId: TEAMS_APP_ID, appPassword: TEAMS_PASSWORD, tenantId: TEAMS_TENANT };

export interface ConnectorCall {
  method: string;
  path: string;
  auth: string;
  json: Record<string, unknown>;
}

export class FakeBotFramework {
  readonly calls: ConnectorCall[] = [];
  tokenRequests = 0;
  keyFetches = 0;
  /** The next connector calls answer 429 with this Retry-After (seconds). */
  rateLimits: number[] = [];
  private readonly key: KeyObject;
  readonly otherKey: KeyObject;
  private count = 0;
  private readonly server = createServer((req, res) => {
    this.handle(req, res).catch((err: unknown) => {
      res.writeHead(500);
      res.end(String(err));
    });
  });

  constructor() {
    this.key = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
    this.otherKey = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  }

  async start(): Promise<void> {
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
  }

  get base(): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  get openIdUrl(): string {
    return `${this.base}/openid`;
  }

  tokenUrl = (tenant: string) => `${this.base}/token/${tenant}`;

  /** The connector address activities name as their serviceUrl. */
  get serviceUrl(): string {
    return `${this.base}/connector/`;
  }

  /** A Bot Framework JWT; `over` replaces claims, `key` signs with another key under the same kid. */
  jwt(over: Record<string, unknown> = {}, opts: { key?: KeyObject; kid?: string; alg?: string } = {}): string {
    const now = Math.floor(Date.now() / 1000);
    const header = { alg: opts.alg ?? "RS256", kid: opts.kid ?? "k1", typ: "JWT" };
    const claims = {
      iss: "https://api.botframework.com",
      aud: TEAMS_APP_ID,
      exp: now + 600,
      nbf: now - 10,
      serviceurl: this.serviceUrl,
      ...over,
    };
    const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
    const data = `${enc(header)}.${enc(claims)}`;
    const sig = sign("RSA-SHA256", Buffer.from(data), opts.key ?? this.key).toString("base64url");
    return `${data}.${sig}`;
  }

  /** A message activity from Teams, as Bot Framework sends it. */
  activity(over: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      type: "message",
      id: "act-1",
      timestamp: "2026-12-08T10:00:00.000Z",
      serviceUrl: this.serviceUrl,
      channelId: "msteams",
      from: { id: "29:abc", aadObjectId: "aad-ada", name: "Ada" },
      conversation: { id: "a:chat1", conversationType: "personal" },
      recipient: { id: `28:${TEAMS_APP_ID}` },
      text: "hello",
      ...over,
    };
  }

  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((r) => this.server.close(r));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks).toString();
    const path = req.url ?? "";
    const answer = (status: number, json: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(json));
    };
    if (path === "/openid")
      return answer(200, { issuer: "https://api.botframework.com", jwks_uri: `${this.base}/keys` });
    if (path === "/keys") {
      this.keyFetches += 1;
      const jwk = this.key.export({ format: "jwk" });
      return answer(200, { keys: [{ kty: "RSA", kid: "k1", n: jwk.n, e: jwk.e, endorsements: ["msteams"] }] });
    }
    if (path.startsWith("/token/")) {
      this.tokenRequests += 1;
      const form = new URLSearchParams(body);
      const good =
        path === `/token/${TEAMS_TENANT}` &&
        form.get("client_id") === TEAMS_APP_ID &&
        form.get("client_secret") === TEAMS_PASSWORD &&
        form.get("scope") === "https://api.botframework.com/.default";
      if (!good) return answer(401, { error: "invalid_client" });
      return answer(200, { token_type: "Bearer", access_token: "connector-token", expires_in: 3600 });
    }
    // An inline attachment on the connector needs the token; a pre-signed file address must not get it.
    if (path.startsWith("/connector/attachments/") || path.startsWith("/files/")) {
      const needs = path.startsWith("/connector/");
      const ok = needs ? req.headers.authorization === "Bearer connector-token" : !req.headers.authorization;
      res.writeHead(ok ? 200 : 401);
      res.end(ok ? `contents of ${path}` : "");
      return;
    }
    if (path.startsWith("/connector/v3/conversations/")) {
      const limit = this.rateLimits.shift();
      if (limit !== undefined) return answer(429, { error: "Too many requests" }, { "retry-after": String(limit) });
      if (req.headers.authorization !== "Bearer connector-token") return answer(401, { message: "Unauthorized" });
      this.calls.push({
        method: req.method ?? "",
        path: decodeURIComponent(path.slice("/connector".length)),
        auth: req.headers.authorization,
        json: JSON.parse(body) as Record<string, unknown>,
      });
      if (req.method === "POST") {
        this.count += 1;
        return answer(201, { id: `reply-${this.count}` });
      }
      return answer(200, { id: "updated" });
    }
    answer(404, { error: "not found" });
  }
}
