// A fake WhatsApp Cloud API (Graph API) for bridge tests (#352): the phone number, messages, media up and down.
// Offline, on 127.0.0.1.
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export const WA_TOKEN = "EAAfake-wa-token-77";
export const WA_SECRET = "fake-app-secret-55";
export const WA_PHONE = "1098765";

export interface WhatsAppCall {
  method: string;
  path: string;
  /** The JSON body, or a multipart form's fields (files as `{name, size, type}`). */
  body: Record<string, unknown>;
}

export type WhatsAppRoute = "phone" | "messages" | "media" | "mediaInfo";

export interface FakeWhatsApp {
  apiBase: string;
  calls: WhatsAppCall[];
  /** Messages sent (POST /messages), in order. */
  sent(): Record<string, unknown>[];
  /** The next calls of `route` fail with this Graph error. */
  failWith(route: WhatsAppRoute, error: { status: number; code: number; retryAfter?: number }, times?: number): void;
  close(): Promise<void>;
}

export async function startFakeWhatsApp(): Promise<FakeWhatsApp> {
  const calls: WhatsAppCall[] = [];
  const failures = new Map<WhatsAppRoute, { status: number; code: number; retryAfter?: number }[]>();
  let next = 0;
  let base = "";

  const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(JSON.stringify(body));
  };

  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      void (async () => {
        const url = new URL(req.url ?? "/", "http://x");
        const method = req.method ?? "GET";
        if (req.headers.authorization !== `Bearer ${WA_TOKEN}`) {
          return json(res, 401, { error: { message: "Invalid OAuth access token.", code: 190 } });
        }
        const file = /^\/files\/(.+)$/.exec(url.pathname);
        if (file) {
          res.writeHead(200, { "content-type": "application/octet-stream" });
          return res.end(`contents of ${file[1]}`);
        }
        const raw = Buffer.concat(chunks);
        const type = req.headers["content-type"] ?? "";
        let body: Record<string, unknown> = {};
        if (type.startsWith("multipart/form-data")) {
          const form = await new Request("http://x", {
            method: "POST",
            headers: { "content-type": type },
            body: new Uint8Array(raw),
          }).formData();
          for (const [k, v] of form) body[k] = typeof v === "string" ? v : { name: v.name, size: v.size, type: v.type };
        } else if (raw.length > 0) {
          body = JSON.parse(raw.toString()) as Record<string, unknown>;
        }
        calls.push({ method, path: url.pathname, body });
        const parts = url.pathname.split("/").filter(Boolean);
        const route: WhatsAppRoute | undefined =
          parts.length === 1 && parts[0] === WA_PHONE
            ? "phone"
            : parts.length === 2 && parts[0] === WA_PHONE && parts[1] === "messages"
              ? "messages"
              : parts.length === 2 && parts[0] === WA_PHONE && parts[1] === "media"
                ? "media"
                : parts.length === 1 && parts[0]?.startsWith("media-")
                  ? "mediaInfo"
                  : undefined;
        if (!route) return json(res, 404, { error: { message: "Unknown path", code: 100 } });
        const fail = failures.get(route)?.shift();
        if (fail) {
          return json(
            res,
            fail.status,
            { error: { message: `Fake error ${fail.code}`, code: fail.code } },
            fail.retryAfter === undefined ? {} : { "retry-after": String(fail.retryAfter) },
          );
        }
        switch (route) {
          case "phone":
            return json(res, 200, { id: WA_PHONE, display_phone_number: "+1 555 0100", verified_name: "Smarty" });
          case "messages":
            // Read receipts are fire-and-forget, so they take no number and the ids stay deterministic.
            if (body.status === "read") return json(res, 200, { success: true });
            next += 1;
            return json(res, 200, { messages: [{ id: `wamid.${next}` }] });
          case "media":
            next += 1;
            return json(res, 200, { id: `media-up-${next}` });
          case "mediaInfo":
            return json(res, 200, { url: `${base}/files/${parts[0]}`, mime_type: "text/plain", file_size: 20 });
        }
      })().catch((err: unknown) => json(res, 500, { error: { message: String(err), code: 1 } }));
    });
  });

  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    apiBase: base,
    calls,
    sent: () => calls.filter((c) => c.path.endsWith("/messages") && c.body.status === undefined).map((c) => c.body),
    failWith: (route, error, times = 1) => failures.set(route, Array(times).fill(error)),
    close: async () => {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    },
  };
}
