// A Microsoft identity platform and Graph emulator (#290): the v2.0 authorize and token endpoints for a public
// client with PKCE (S256), the device-code flow (#306), and the Graph mail, calendar and OneDrive calls the connector makes. Offline and
// in-memory. emulate.dev covers Entra sign-in only for clients with a secret and Graph only for /me, so this is ours.
import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

type Json = Record<string, unknown>;

export interface GraphMessage {
  id: string;
  subject: string;
  from: string;
  to: string[];
  body: string;
  contentType: "Text" | "HTML";
  receivedDateTime: string;
  folder: "inbox" | "drafts" | "sentitems";
}

export interface GraphEvent {
  id: string;
  subject: string;
  start: { dateTime: string; timeZone: string };
  end: { dateTime: string; timeZone: string };
  attendees: string[];
}

export interface DriveItem {
  id: string;
  name: string;
  mimeType: string;
  content: string;
}

export interface MicrosoftEmulator {
  url: string;
  /** The tenant-scoped authority, like real …/common. */
  authority: string;
  state: { messages: GraphMessage[]; events: GraphEvent[]; files: DriveItem[] };
  /** Every token issued so far stops working, as after an hour. */
  expireAccessTokens(): void;
  /** How many token requests used the refresh grant. */
  refreshes: number;
  /** The next authorize answers with this error instead of a code. */
  denyNext(error: string): void;
  /** The person types this device code and agrees (#306); polls answer authorization_pending until then. */
  approveDevice(userCode: string): void;
  /** Device-code polls so far, and how many were told to slow down (the first one is). */
  devicePolls: number;
  slowDowns: number;
  close(): Promise<void>;
}

const read = async (req: IncomingMessage): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
};

function send(res: ServerResponse, status: number, body?: unknown): void {
  if (body === undefined) {
    res.writeHead(status).end();
    return;
  }
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}

const graphError = (res: ServerResponse, status: number, code: string, message: string) =>
  send(res, status, { error: { code, message } });

const id = () => randomBytes(12).toString("base64url");
const toAddresses = (v: unknown): string[] =>
  Array.isArray(v)
    ? v.map((r) => String(((r as Json).emailAddress as Json | undefined)?.address ?? "")).filter(Boolean)
    : [];

export async function startMicrosoftEmulator(o: {
  user: { email: string; name: string };
  clientId: string;
  redirectUris: string[];
  seed?: Partial<MicrosoftEmulator["state"]>;
}): Promise<MicrosoftEmulator> {
  const state: MicrosoftEmulator["state"] = {
    messages: o.seed?.messages ?? [],
    events: o.seed?.events ?? [],
    files: o.seed?.files ?? [],
  };
  const codes = new Map<string, { challenge: string; redirect: string; scope: string }>();
  const access = new Set<string>();
  const refresh = new Set<string>();
  let deny: string | undefined;
  const emu = { refreshes: 0, devicePolls: 0, slowDowns: 0 };
  const devices = new Map<string, { userCode: string; scope: string; approved: boolean }>();

  const issue = (scope: string) => {
    const a = `eyJ0eXAi.${id()}`;
    const r = `M.R3_${id()}`;
    access.add(a);
    refresh.add(r);
    return { token_type: "Bearer", scope, expires_in: 3600, access_token: a, refresh_token: r };
  };

  const identity = async (req: IncomingMessage, res: ServerResponse, url: URL) => {
    const tail = url.pathname.replace(/^\/common/, "");
    if (req.method === "GET" && tail === "/oauth2/v2.0/authorize") {
      const q = url.searchParams;
      const redirect = q.get("redirect_uri") ?? "";
      if (q.get("client_id") !== o.clientId) return send(res, 400, { error: "unauthorized_client" });
      // Loopback redirects match whatever the port, as on the real service.
      const bare = (u: string) => u.replace(/^(http:\/\/localhost):\d+/, "$1");
      if (!o.redirectUris.some((r) => bare(r) === bare(redirect))) return send(res, 400, { error: "invalid_request" });
      if (q.get("code_challenge_method") !== "S256" || !q.get("code_challenge"))
        return send(res, 400, { error: "invalid_request", error_description: "PKCE required" });
      const back = new URL(redirect);
      back.searchParams.set("state", q.get("state") ?? "");
      if (deny) {
        back.searchParams.set("error", deny);
        deny = undefined;
      } else {
        const code = id();
        codes.set(code, { challenge: q.get("code_challenge") ?? "", redirect, scope: q.get("scope") ?? "" });
        back.searchParams.set("code", code);
      }
      // The person picks their account and agrees: straight back.
      res.writeHead(302, { location: back.toString() }).end();
      return;
    }
    if (req.method === "POST" && tail === "/oauth2/v2.0/devicecode") {
      const form = new URLSearchParams(await read(req));
      if (form.get("client_id") !== o.clientId) return send(res, 400, { error: "invalid_client" });
      const deviceCode = id();
      const userCode = randomBytes(4).toString("hex").toUpperCase();
      devices.set(deviceCode, { userCode, scope: form.get("scope") ?? "", approved: false });
      return send(res, 200, {
        device_code: deviceCode,
        user_code: userCode,
        verification_uri: "https://microsoft.com/devicelogin",
        expires_in: 900,
        interval: 1,
      });
    }
    if (req.method === "POST" && tail === "/oauth2/v2.0/token") {
      const form = new URLSearchParams(await read(req));
      if (form.get("client_id") !== o.clientId) return send(res, 400, { error: "invalid_client" });
      if (form.has("client_secret"))
        return send(res, 401, {
          error: "invalid_client",
          error_description: "Public clients can't send a client secret.",
        });
      if (form.get("grant_type") === "authorization_code") {
        const c = codes.get(form.get("code") ?? "");
        codes.delete(form.get("code") ?? "");
        const verifier = form.get("code_verifier") ?? "";
        if (!c) return send(res, 400, { error: "invalid_grant", error_description: "The code is unknown or used." });
        if (createHash("sha256").update(verifier).digest("base64url") !== c.challenge)
          return send(res, 400, { error: "invalid_grant", error_description: "The code verifier doesn't match." });
        if (form.get("redirect_uri") !== c.redirect) return send(res, 400, { error: "invalid_grant" });
        return send(res, 200, issue(c.scope));
      }
      if (form.get("grant_type") === "urn:ietf:params:oauth:grant-type:device_code") {
        const d = devices.get(form.get("device_code") ?? "");
        if (!d) return send(res, 400, { error: "expired_token" });
        emu.devicePolls++;
        if (emu.devicePolls === 1) {
          emu.slowDowns++;
          return send(res, 400, { error: "slow_down" });
        }
        if (!d.approved) return send(res, 400, { error: "authorization_pending" });
        devices.delete(form.get("device_code") ?? "");
        return send(res, 200, issue(d.scope));
      }
      if (form.get("grant_type") === "refresh_token") {
        const r = form.get("refresh_token") ?? "";
        if (!refresh.delete(r)) return send(res, 400, { error: "invalid_grant" });
        emu.refreshes++;
        return send(res, 200, issue("openid offline_access"));
      }
      return send(res, 400, { error: "unsupported_grant_type" });
    }
    return send(res, 404, { error: "not_found" });
  };

  const messageView = (m: GraphMessage): Json => ({
    id: m.id,
    subject: m.subject,
    from: { emailAddress: { address: m.from } },
    toRecipients: m.to.map((a) => ({ emailAddress: { address: a } })),
    receivedDateTime: m.receivedDateTime,
    bodyPreview: m.body.replace(/<[^>]+>/g, "").slice(0, 255),
    body: { contentType: m.contentType.toLowerCase(), content: m.body },
  });

  const graph = async (req: IncomingMessage, res: ServerResponse, url: URL) => {
    const auth = req.headers.authorization ?? "";
    if (!auth.startsWith("Bearer ") || !access.has(auth.slice(7)))
      return graphError(res, 401, "InvalidAuthenticationToken", "Access token has expired or is not yet valid.");
    const path = decodeURIComponent(url.pathname.replace(/^\/v1\.0/, ""));
    const q = url.searchParams;
    const top = Number(q.get("$top") ?? 10);
    if (req.method === "GET" && path === "/me") {
      return send(res, 200, { mail: o.user.email, userPrincipalName: o.user.email, displayName: o.user.name });
    }
    if (path === "/me/messages" && req.method === "GET") {
      const words = (q.get("$search") ?? "").replace(/"/g, "").toLowerCase().trim();
      const found = state.messages
        .filter((m) => m.folder !== "drafts")
        .filter((m) => !words || `${m.subject} ${m.from} ${m.body}`.toLowerCase().includes(words))
        .sort((a, b) => b.receivedDateTime.localeCompare(a.receivedDateTime))
        .slice(0, top);
      return send(res, 200, { value: found.map(messageView) });
    }
    if (path === "/me/messages" && req.method === "POST") {
      const b = JSON.parse(await read(req)) as Json;
      const body = (b.body as Json | undefined) ?? {};
      const m: GraphMessage = {
        id: id(),
        subject: String(b.subject ?? ""),
        from: o.user.email,
        to: toAddresses(b.toRecipients),
        body: String(body.content ?? ""),
        contentType: body.contentType === "HTML" ? "HTML" : "Text",
        receivedDateTime: new Date().toISOString(),
        folder: "drafts",
      };
      state.messages.push(m);
      return send(res, 201, messageView(m));
    }
    const one = /^\/me\/messages\/([^/]+)$/.exec(path);
    if (one && req.method === "GET") {
      const m = state.messages.find((x) => x.id === one[1]);
      return m ? send(res, 200, messageView(m)) : graphError(res, 404, "ErrorItemNotFound", "Not found.");
    }
    if (path === "/me/sendMail" && req.method === "POST") {
      const b = JSON.parse(await read(req)) as Json;
      const msg = (b.message as Json | undefined) ?? {};
      const to = toAddresses(msg.toRecipients);
      if (!to.length) return graphError(res, 400, "ErrorInvalidRecipients", "At least one recipient is required.");
      state.messages.push({
        id: id(),
        subject: String(msg.subject ?? ""),
        from: o.user.email,
        to,
        body: String((msg.body as Json | undefined)?.content ?? ""),
        contentType: "Text",
        receivedDateTime: new Date().toISOString(),
        folder: "sentitems",
      });
      return send(res, 202);
    }
    if (path === "/me/calendarView" && req.method === "GET") {
      const from = q.get("startDateTime");
      const to = q.get("endDateTime");
      if (!from || !to)
        return graphError(res, 400, "ErrorInvalidParameter", "startDateTime and endDateTime are required.");
      const inRange = state.events.filter(
        (e) =>
          Date.parse(`${e.end.dateTime}Z`) > Date.parse(from) && Date.parse(`${e.start.dateTime}Z`) < Date.parse(to),
      );
      return send(res, 200, {
        value: inRange.slice(0, top).map((e) => ({
          ...e,
          attendees: e.attendees.map((a) => ({ emailAddress: { address: a } })),
        })),
      });
    }
    if (path === "/me/events" && req.method === "POST") {
      const b = JSON.parse(await read(req)) as Json;
      const e: GraphEvent = {
        id: id(),
        subject: String(b.subject ?? ""),
        start: b.start as GraphEvent["start"],
        end: b.end as GraphEvent["end"],
        attendees: toAddresses(b.attendees),
      };
      state.events.push(e);
      return send(res, 201, { ...e, webLink: `https://outlook.example/calendar/item/${e.id}` });
    }
    const search = /^\/me\/drive\/root\/search\(q='(.*)'\)$/.exec(path);
    if (search && req.method === "GET") {
      const words = (search[1] ?? "").replace(/''/g, "'").toLowerCase();
      const found = state.files.filter((f) => `${f.name} ${f.content}`.toLowerCase().includes(words)).slice(0, top);
      return send(res, 200, {
        value: found.map((f) => ({
          id: f.id,
          name: f.name,
          file: { mimeType: f.mimeType },
          webUrl: `https://onedrive.example/${f.id}`,
        })),
      });
    }
    const item = /^\/me\/drive\/items\/([^/]+)(\/content)?$/.exec(path);
    if (item && req.method === "GET") {
      const f = state.files.find((x) => x.id === item[1]);
      if (!f) return graphError(res, 404, "itemNotFound", "The resource could not be found.");
      if (item[2]) {
        res.writeHead(200, { "content-type": f.mimeType }).end(f.content);
        return;
      }
      return send(res, 200, { id: f.id, name: f.name, size: f.content.length, file: { mimeType: f.mimeType } });
    }
    return graphError(res, 400, "BadRequest", `Unsupported: ${req.method} ${path}`);
  };

  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const handle = url.pathname.startsWith("/v1.0/") || url.pathname === "/v1.0" ? graph : identity;
    handle(req, res, url).catch((err: unknown) => {
      if (!res.headersSent) send(res, 500, { error: String(err) });
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url: base,
    authority: `${base}/common`,
    state,
    get refreshes() {
      return emu.refreshes;
    },
    expireAccessTokens: () => access.clear(),
    denyNext: (error) => {
      deny = error;
    },
    approveDevice: (userCode) => {
      for (const d of devices.values()) if (d.userCode === userCode) d.approved = true;
    },
    get devicePolls() {
      return emu.devicePolls;
    },
    get slowDowns() {
      return emu.slowDowns;
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}
