// An MCP server behind OAuth for the sign-in tests (#34), on loopback: the protected-resource and authorization-server
// metadata, client registration, an authorize endpoint the test plays the browser for, a token endpoint that checks
// PKCE and refreshes, and the MCP endpoint itself, which wants a bearer token.
import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

export interface OAuthServer {
  base: string;
  /** The URL of the MCP endpoint. */
  mcpUrl: string;
  /** Clients registered so far. */
  registered: { client_id: string; redirect_uris: string[] }[];
  /** Plays the user's browser: follows an authorization URL and gives back where it redirects (code and state). */
  authorize(url: string): Promise<URL>;
  /** Makes the current access token stop working, so the next call must refresh. */
  expireAccess(): void;
  tokensIssued: number;
  close(): Promise<void>;
}

/** An access token longer than one keychain entry holds, as some services' are. */
const longToken = () => `at_${randomBytes(1800).toString("base64url")}`;

export async function startOAuthServer(): Promise<OAuthServer> {
  const codes = new Map<string, { challenge: string; redirect: string; client: string }>();
  const access = new Set<string>();
  const refresh = new Set<string>();
  const state: OAuthServer = {
    base: "",
    mcpUrl: "",
    registered: [],
    tokensIssued: 0,
    authorize: async () => new URL("about:blank"),
    expireAccess: () => access.clear(),
    close: async () => {},
  };

  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const body = async (req: IncomingMessage) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    return Buffer.concat(chunks).toString("utf8");
  };
  const issue = () => {
    const a = longToken();
    const r = `rt_${randomBytes(16).toString("hex")}`;
    access.add(a);
    refresh.add(r);
    state.tokensIssued++;
    return { access_token: a, refresh_token: r, token_type: "Bearer", expires_in: 3600 };
  };

  const server: Server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", state.base);
      const path = url.pathname;
      if (path.startsWith("/.well-known/oauth-protected-resource")) {
        return json(res, 200, { resource: state.mcpUrl, authorization_servers: [state.base] });
      }
      if (path === "/.well-known/oauth-authorization-server") {
        return json(res, 200, {
          issuer: state.base,
          authorization_endpoint: `${state.base}/authorize`,
          token_endpoint: `${state.base}/token`,
          registration_endpoint: `${state.base}/register`,
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["none"],
        });
      }
      if (path === "/register" && req.method === "POST") {
        const meta = JSON.parse(await body(req)) as { redirect_uris: string[] };
        const client = { ...meta, client_id: `client_${state.registered.length + 1}` };
        state.registered.push(client);
        return json(res, 201, client);
      }
      if (path === "/authorize") {
        const q = url.searchParams;
        const client = state.registered.find((c) => c.client_id === q.get("client_id"));
        const redirect = q.get("redirect_uri") ?? "";
        if (!client || !client.redirect_uris.includes(redirect) || q.get("code_challenge_method") !== "S256") {
          return json(res, 400, { error: "invalid_request" });
        }
        const code = `code_${randomBytes(8).toString("hex")}`;
        codes.set(code, { challenge: q.get("code_challenge") ?? "", redirect, client: client.client_id });
        const back = new URL(redirect);
        back.searchParams.set("code", code);
        back.searchParams.set("state", q.get("state") ?? "");
        res.writeHead(302, { location: back.toString() });
        return res.end();
      }
      if (path === "/token" && req.method === "POST") {
        const form = new URLSearchParams(await body(req));
        if (form.get("grant_type") === "authorization_code") {
          const saved = codes.get(form.get("code") ?? "");
          codes.delete(form.get("code") ?? "");
          const verifier = form.get("code_verifier") ?? "";
          const challenge = createHash("sha256").update(verifier).digest("base64url");
          if (!saved || saved.challenge !== challenge || saved.redirect !== form.get("redirect_uri")) {
            return json(res, 400, { error: "invalid_grant" });
          }
          return json(res, 200, issue());
        }
        if (form.get("grant_type") === "refresh_token" && refresh.delete(form.get("refresh_token") ?? "")) {
          return json(res, 200, issue());
        }
        return json(res, 400, { error: "invalid_grant" });
      }
      if (path === "/mcp") {
        const auth = req.headers.authorization ?? "";
        if (!auth.startsWith("Bearer ") || !access.has(auth.slice(7))) {
          res.writeHead(401, {
            "www-authenticate": `Bearer resource_metadata="${state.base}/.well-known/oauth-protected-resource/mcp"`,
            "content-type": "application/json",
          });
          return res.end(JSON.stringify({ error: "invalid_token" }));
        }
        const raw = await body(req);
        const mcp = new McpServer({ name: "test-tracker", version: "1.0.0" });
        mcp.registerTool(
          "list_issues",
          { description: "Lists open issues.", annotations: { readOnlyHint: true } },
          async () => ({ content: [{ type: "text", text: "ISS-1 Fix the login page" }] }),
        );
        mcp.registerTool(
          "create_issue",
          { description: "Creates an issue.", inputSchema: { title: z.string() } },
          async ({ title }) => ({ content: [{ type: "text", text: `Created ISS-2 "${title}"` }] }),
        );
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
          enableJsonResponse: true,
        });
        res.on("close", () => {
          void transport.close();
          void mcp.close();
        });
        await mcp.connect(transport);
        await transport.handleRequest(req, res, raw ? JSON.parse(raw) : undefined);
        return;
      }
      json(res, 404, { error: "not found" });
    })().catch((err: unknown) => {
      if (!res.headersSent) json(res, 500, { error: String(err) });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  state.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  state.mcpUrl = `${state.base}/mcp`;
  state.authorize = async (authorizeUrl: string) => {
    const r = await fetch(authorizeUrl, { redirect: "manual" });
    const location = r.headers.get("location");
    if (r.status !== 302 || !location) throw new Error(`authorize answered ${r.status}: ${await r.text()}`);
    return new URL(location);
  };
  state.close = () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
  return state;
}
