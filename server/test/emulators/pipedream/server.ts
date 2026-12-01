// Pipedream Connect emulator (#173): the calls the pipedream source uses, replaying the recorded examples in
// fixtures/recorded/api.json. Checks the client credentials, the bearer token and x-pd-environment.
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

export const RECORDED: Json = JSON.parse(
  readFileSync(join(import.meta.dirname, "fixtures", "recorded", "api.json"), "utf8"),
) as Json;
const copy = <T = Json>(key: string): T => structuredClone(RECORDED[key]) as T;

export interface PipedreamCall {
  method: string;
  path: string;
  body: unknown;
}

export class PipedreamEmulator {
  readonly calls: PipedreamCall[] = [];
  /** Accounts made by "signing in", by app slug. */
  readonly accounts = new Map<string, string>();
  run?: (body: Json) => { status: number; body: unknown };
  tokensIssued = 0;
  private server?: Server;
  private readonly client: { id: string; secret: string; project: string };

  constructor(client: { id: string; secret: string; project: string }) {
    this.client = client;
  }

  /** The user finishing sign-in for an app: an account appears. */
  signIn(app: string): string {
    const id = `apn_emu${this.accounts.size + 1}`;
    this.accounts.set(app, id);
    return id;
  }

  async start(): Promise<string> {
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const text = Buffer.concat(chunks).toString("utf8");
      const body: unknown = text ? JSON.parse(text) : undefined;
      const url = new URL(req.url ?? "/", "http://emulator");
      const path = url.pathname.replace(/^\/v1/, "");
      this.calls.push({ method: req.method ?? "", path: `${path}${url.search}`, body });
      const send = (status: number, value: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(value));
      };
      if (req.method === "POST" && path === "/oauth/token") {
        const ok =
          isRecord(body) &&
          body.grant_type === "client_credentials" &&
          body.client_id === this.client.id &&
          body.client_secret === this.client.secret;
        if (!ok) return send(401, copy("error"));
        this.tokensIssued += 1;
        return send(200, copy("oauth_token"));
      }
      const token = copy<Json>("oauth_token").access_token;
      if (req.headers.authorization !== `Bearer ${String(token)}`) return send(401, copy("error"));
      const env = req.headers["x-pd-environment"];
      if (env !== "development" && env !== "production") return send(400, copy("error"));

      if (req.method === "GET" && path === "/connect/apps") {
        if (url.searchParams.get("after")) return send(200, { data: [], page_info: { total_count: 1, count: 0 } });
        const page = copy("apps");
        const q = (url.searchParams.get("q") ?? "").toLowerCase();
        const items = Array.isArray(page.data) ? page.data.filter(isRecord) : [];
        page.data = items.filter((a) => `${a.name_slug} ${a.name}`.toLowerCase().includes(q));
        return send(200, page);
      }
      const prefix = `/connect/${this.client.project}`;
      if (!path.startsWith(prefix)) return send(404, copy("error"));
      const rest = path.slice(prefix.length);
      if (req.method === "POST" && rest === "/tokens") {
        if (!isRecord(body) || typeof body.external_user_id !== "string") return send(400, copy("error"));
        return send(200, copy("connect_token"));
      }
      const accounts = /^\/users\/([^/]+)\/accounts$/.exec(rest);
      if (req.method === "GET" && accounts) {
        const app = url.searchParams.get("app") ?? "";
        const id = this.accounts.get(app);
        const recorded = copy<Json[]>("accounts");
        return send(
          200,
          id && recorded[0] ? [{ ...recorded[0], id, external_id: decodeURIComponent(accounts[1] ?? "") }] : [],
        );
      }
      if (req.method === "GET" && rest === "/actions") {
        if (url.searchParams.get("after")) return send(200, { data: [], page_info: { total_count: 2, count: 0 } });
        return send(
          200,
          url.searchParams.get("app") === "slack"
            ? copy("actions")
            : { data: [], page_info: { count: 0, total_count: 0 } },
        );
      }
      if (req.method === "POST" && rest === "/actions/run" && isRecord(body)) {
        const reply = this.run?.(body) ?? { status: 200, body: copy("run") };
        return send(reply.status, reply.body);
      }
      send(404, copy("error"));
    });
    this.server = server;
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  }

  async stop(): Promise<void> {
    const server = this.server;
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
}
