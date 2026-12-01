// Composio emulator (#173): Composio's v3.1 calls that the composio source uses, replaying the recorded examples in
// fixtures/recorded/api.json. Offline and deterministic; tests "sign in" with activate().
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

export const RECORDED: Json = JSON.parse(
  readFileSync(join(import.meta.dirname, "fixtures", "recorded", "api.json"), "utf8"),
) as Json;
const copy = (key: string): Json => structuredClone(RECORDED[key]) as Json;

export interface ComposioCall {
  method: string;
  path: string;
  body: unknown;
}

export class ComposioEmulator {
  readonly calls: ComposioCall[] = [];
  /** Connected accounts by id, and their status. */
  readonly accounts = new Map<string, string>();
  /** Replaces the answer to a tool run (default: the recorded run). */
  execute?: (slug: string, body: Json) => { status: number; body: unknown };
  private n = 0;
  private server?: Server;
  private readonly key: string;

  constructor(key: string) {
    this.key = key;
  }

  activate(accountId: string): void {
    this.accounts.set(accountId, "ACTIVE");
  }

  async start(): Promise<string> {
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const text = Buffer.concat(chunks).toString("utf8");
      const body: unknown = text ? JSON.parse(text) : undefined;
      const url = new URL(req.url ?? "/", "http://emulator");
      const path = url.pathname.replace(/^\/api\/v3\.1/, "");
      this.calls.push({ method: req.method ?? "", path: `${path}${url.search}`, body });
      const send = (status: number, value: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(value));
      };
      if (req.headers["x-api-key"] !== this.key) return send(401, copy("error"));
      const id = (prefix: string) => `${prefix}${++this.n}`;

      if (req.method === "GET" && path === "/toolkits") {
        const page = copy("toolkits");
        const search = (url.searchParams.get("search") ?? "").toLowerCase();
        const items = Array.isArray(page.items) ? page.items.filter(isRecord) : [];
        page.items = items.filter((t) => `${t.slug} ${t.name}`.toLowerCase().includes(search));
        return send(200, page);
      }
      if (req.method === "POST" && path === "/auth_configs") {
        const out = copy("auth_config");
        const slug = isRecord(body) && isRecord(body.toolkit) ? body.toolkit.slug : undefined;
        out.toolkit = { slug };
        if (isRecord(out.auth_config)) out.auth_config.id = id("ac_emu_");
        return send(201, out);
      }
      if (req.method === "POST" && path === "/connected_accounts/link") {
        const out = copy("link");
        const account = id("ca_emu_");
        this.accounts.set(account, "INITIATED");
        out.connected_account_id = account;
        out.redirect_url = `https://connect.example.test/link/${account}`;
        return send(201, out);
      }
      const accountMatch = /^\/connected_accounts\/([^/]+)$/.exec(path);
      if (req.method === "GET" && accountMatch?.[1]) {
        const status = this.accounts.get(decodeURIComponent(accountMatch[1]));
        if (!status) return send(404, copy("error"));
        return send(200, { ...copy("account"), id: decodeURIComponent(accountMatch[1]), status });
      }
      if (req.method === "GET" && path === "/tools") {
        const page = copy("tools");
        const slug = url.searchParams.get("toolkit_slug");
        const items = Array.isArray(page.items) ? page.items.filter(isRecord) : [];
        page.items = items.filter((t) => isRecord(t.toolkit) && t.toolkit.slug === slug);
        return send(200, page);
      }
      const run = /^\/tools\/execute\/([^/]+)$/.exec(path);
      if (req.method === "POST" && run?.[1] && isRecord(body)) {
        if (this.accounts.get(String(body.connected_account_id)) !== "ACTIVE") return send(400, copy("error"));
        const reply = this.execute?.(decodeURIComponent(run[1]), body) ?? { status: 200, body: copy("execute") };
        return send(reply.status, reply.body);
      }
      send(404, copy("error"));
    });
    this.server = server;
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v3.1`;
  }

  async stop(): Promise<void> {
    const server = this.server;
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
}
