// Gmail and Microsoft Graph mail emulators for tests (#280): serve the recorded answers in fixtures/ to a request
// with the expected bearer token, and the recorded 401 to any other. Offline and deterministic.
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

type Json = Record<string, unknown>;
const dir = join(import.meta.dirname, "fixtures");
const load = (name: string): Json => JSON.parse(readFileSync(join(dir, name), "utf8")) as Json;
export const eml = (name: string): string => readFileSync(join(dir, name), "utf8");
export const GMAIL = load("gmail.json");
export const GRAPH = load("graph.json");

export interface MailApiEmulator {
  base: string;
  /** Paths (with query) the emulator was asked for. */
  requests: string[];
  /** Authorization headers it saw, to show where the token went. */
  tokens: string[];
  close(): Promise<void>;
}

/** Starts an emulator of `kind` that accepts `token`. */
export async function startMailApi(kind: "gmail" | "graph", token: string): Promise<MailApiEmulator> {
  const requests: string[] = [];
  const tokens: string[] = [];
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    requests.push(`${url.pathname}${url.search}`);
    tokens.push(req.headers.authorization ?? "");
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const fixtures = kind === "gmail" ? GMAIL : GRAPH;
    if (req.headers.authorization !== `Bearer ${token}`) return json(401, fixtures.unauthenticated);
    const p = decodeURIComponent(url.pathname);
    if (kind === "gmail") {
      const messages = GMAIL.messages as Record<string, Json>;
      if (p === "/gmail/v1/users/me/profile") return json(200, GMAIL.profile);
      if (p === "/gmail/v1/users/me/messages") return json(200, GMAIL.list);
      const m = /^\/gmail\/v1\/users\/me\/messages\/([^/]+)$/.exec(p);
      const msg = m?.[1] ? messages[m[1]] : undefined;
      if (!msg)
        return json(404, { error: { code: 404, message: "Requested entity was not found.", status: "NOT_FOUND" } });
      const { rawFrom, payload, ...rest } = msg;
      if (url.searchParams.get("format") === "raw") {
        return json(200, { ...rest, raw: Buffer.from(eml(String(rawFrom))).toString("base64url") });
      }
      return json(200, { ...rest, payload });
    }
    const list = (GRAPH.list as { value: Json[] }).value;
    if (p === "/v1.0/me") return json(200, GRAPH.me);
    if (p === "/v1.0/me/mailFolders/inbox/messages") {
      return json(200, { ...(GRAPH.list as Json), value: list.map(({ rawFrom: _r, ...m }) => m) });
    }
    const m = /^\/v1\.0\/me\/messages\/([^/]+)(\/\$value)?$/.exec(p);
    const msg = m?.[1] ? list.find((x) => x.id === m[1]) : undefined;
    if (!msg)
      return json(404, { error: { code: "ErrorItemNotFound", message: "The specified object was not found." } });
    if (m?.[2]) {
      res.writeHead(200, { "content-type": "text/plain" });
      return res.end(eml(String(msg.rawFrom)));
    }
    return json(200, { id: msg.id, receivedDateTime: msg.receivedDateTime });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    requests,
    tokens,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
