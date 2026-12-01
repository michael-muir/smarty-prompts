// Push emulators (#177): ntfy, APNs (HTTP/2, ES256 token checked) and FCM (OAuth assertion checked), replaying the
// recorded answers in fixtures/recorded/. Offline and deterministic; emulate.dev covers none of these.
import { createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { createServer as createHttp2Server, type Http2Server } from "node:http2";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

type Json = Record<string, unknown>;
const recorded = (name: string): Json =>
  JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "recorded", `${name}.json`), "utf8")) as Json;
export const RECORDED = { ntfy: recorded("ntfy"), apns: recorded("apns"), fcm: recorded("fcm") };
const copy = (from: Json, key: string): Json => structuredClone(from[key]) as Json;

async function bodyOf(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

/** A JWT's parts, verified with `publicKeyPem`, or undefined when it doesn't verify. */
function verifyJwt(
  jwt: string,
  publicKeyPem: string,
  alg: "ES256" | "RS256",
): { head: Json; claims: Json } | undefined {
  const [h, c, s] = jwt.split(".");
  if (!h || !c || !s) return undefined;
  const ok = verify(
    "sha256",
    Buffer.from(`${h}.${c}`),
    alg === "ES256" ? { key: createPublicKey(publicKeyPem), dsaEncoding: "ieee-p1363" } : createPublicKey(publicKeyPem),
    Buffer.from(s, "base64url"),
  );
  if (!ok) return undefined;
  return {
    head: JSON.parse(Buffer.from(h, "base64url").toString("utf8")) as Json,
    claims: JSON.parse(Buffer.from(c, "base64url").toString("utf8")) as Json,
  };
}

async function listen(server: Server | Http2Server): Promise<string> {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

export class NtfyEmulator {
  readonly messages: { topic: string; body: string; priority: string | undefined }[] = [];
  readonly gone = new Set<string>();
  private server?: Server;

  async start(): Promise<string> {
    this.server = createServer(async (req, res) => {
      const body = await bodyOf(req);
      const topic = (req.url ?? "/").slice(1);
      res.setHeader("content-type", "application/json");
      if (req.method !== "POST" || !topic) return res.writeHead(400).end("{}");
      if (this.gone.has(topic))
        return res.writeHead(404).end(JSON.stringify({ code: 40401, http: 404, error: "page not found" }));
      const priority = req.headers.priority;
      this.messages.push({ topic, body, priority: typeof priority === "string" ? priority : undefined });
      res.writeHead(200).end(JSON.stringify({ ...copy(RECORDED.ntfy, "publish"), topic, message: body }));
    });
    return listen(this.server);
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
  }
}

export class ApnsEmulator {
  readonly delivered: { token: string; topic: string; body: Json }[] = [];
  readonly unregistered = new Set<string>();
  private server?: Http2Server;
  private readonly expect: { publicKey: string; teamId: string; keyId: string; bundleId: string };

  constructor(expect: { publicKey: string; teamId: string; keyId: string; bundleId: string }) {
    this.expect = expect;
  }

  async start(): Promise<string> {
    const server = createHttp2Server();
    server.on("stream", (stream, headers) => {
      const chunks: Buffer[] = [];
      stream.on("data", (d: Buffer) => chunks.push(d));
      stream.on("end", () => {
        const reply = (status: number, body?: Json, extra: Record<string, string> = {}) => {
          stream.respond({ ":status": status, "content-type": "application/json", ...extra });
          stream.end(body ? JSON.stringify(body) : undefined);
        };
        const auth = String(headers.authorization ?? "");
        const jwt = auth.startsWith("bearer ") ? verifyJwt(auth.slice(7), this.expect.publicKey, "ES256") : undefined;
        if (!jwt || jwt.head.kid !== this.expect.keyId || jwt.claims.iss !== this.expect.teamId) {
          return reply(403, { reason: "InvalidProviderToken" });
        }
        if (headers["apns-topic"] !== this.expect.bundleId) return reply(400, { reason: "DeviceTokenNotForTopic" });
        const token = String(headers[":path"] ?? "").replace(/^\/3\/device\//, "");
        if (!/^[0-9a-f]{64}$/i.test(token)) return reply(400, copy(RECORDED.apns, "bad_device_token"));
        if (this.unregistered.has(token)) return reply(410, copy(RECORDED.apns, "unregistered"));
        this.delivered.push({
          token,
          topic: String(headers["apns-topic"]),
          body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as Json,
        });
        const id = copy(RECORDED.apns, "success_headers")["apns-id"];
        reply(200, undefined, { "apns-id": String(id) });
      });
    });
    this.server = server;
    return listen(server);
  }

  async stop(): Promise<void> {
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
  }
}

export class FcmEmulator {
  readonly delivered: { project: string; message: Json }[] = [];
  readonly unregistered = new Set<string>();
  tokensIssued = 0;
  private server?: Server;
  private readonly expect: { publicKey: string; clientEmail: string; project: string };
  /** Set once started: the token endpoint, for the service account's token_uri. */
  tokenUri = "";

  constructor(expect: { publicKey: string; clientEmail: string; project: string }) {
    this.expect = expect;
  }

  async start(): Promise<string> {
    const issued = String(copy(RECORDED.fcm, "token").access_token);
    this.server = createServer(async (req, res) => {
      const text = await bodyOf(req);
      const json = (status: number, body: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (req.method === "POST" && req.url === "/token") {
        const form = new URLSearchParams(text);
        const jwt = verifyJwt(form.get("assertion") ?? "", this.expect.publicKey, "RS256");
        const ok =
          form.get("grant_type") === "urn:ietf:params:oauth:grant-type:jwt-bearer" &&
          jwt?.claims.iss === this.expect.clientEmail &&
          jwt.claims.aud === this.tokenUri &&
          String(jwt.claims.scope).includes("firebase.messaging");
        if (!ok) return json(400, { error: "invalid_grant", error_description: "Invalid JWT Signature." });
        this.tokensIssued += 1;
        return json(200, copy(RECORDED.fcm, "token"));
      }
      const send = /^\/v1\/projects\/([^/]+)\/messages:send$/.exec(req.url ?? "");
      if (req.method === "POST" && send) {
        if (req.headers.authorization !== `Bearer ${issued}`) {
          return json(401, {
            error: { code: 401, message: "Request had invalid authentication credentials.", status: "UNAUTHENTICATED" },
          });
        }
        const body = JSON.parse(text) as { message: Json };
        if (this.unregistered.has(String(body.message.token))) return json(404, copy(RECORDED.fcm, "unregistered"));
        this.delivered.push({ project: decodeURIComponent(send[1] ?? ""), message: body.message });
        return json(200, copy(RECORDED.fcm, "sent"));
      }
      json(404, {});
    });
    const base = await listen(this.server);
    this.tokenUri = `${base}/token`;
    return base;
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
  }
}
