// A fake Telegram Bot API for bridge tests (#323): long-polled getUpdates with offsets, and the reply methods. Offline.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export const TG_TOKEN = "123456:fake-Tg77-secret";

export interface TelegramCall {
  method: string;
  /** The JSON body, or a multipart form's text fields (files as `{name, size, text}`). */
  body: Record<string, unknown>;
}

export interface FakeTelegram {
  apiBase: string;
  calls: TelegramCall[];
  /** Queues an update; its `update_id` is given in order from 1. */
  update(u: Record<string, unknown>): number;
  /** Updates Telegram still holds (not yet confirmed by an offset). */
  pending(): number;
  /** getUpdates calls waiting right now. */
  waiting(): number;
  /** The next calls of `method` fail with this Bot API error. */
  failWith(method: string, error: { code: number; description: string; retryAfter?: number }, times?: number): void;
  close(): Promise<void>;
}

export async function startFakeTelegram(): Promise<FakeTelegram> {
  const calls: TelegramCall[] = [];
  let queue: Record<string, unknown>[] = [];
  let nextId = 1;
  let messageId = 100;
  const polls = new Set<() => void>();
  const failures = new Map<string, { code: number; description: string; retryAfter?: number }[]>();

  const send = (res: ServerResponse, status: number, body: unknown) => {
    if (res.writableEnded || res.destroyed) return;
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const ok = (res: ServerResponse, result: unknown) => send(res, 200, { ok: true, result });

  const readBody = async (req: IncomingMessage, raw: Buffer): Promise<Record<string, unknown>> => {
    const type = req.headers["content-type"] ?? "";
    if (type.startsWith("multipart/form-data")) {
      const form = await new Request("http://x", {
        method: "POST",
        headers: { "content-type": type },
        body: new Uint8Array(raw),
      }).formData();
      const out: Record<string, unknown> = {};
      for (const [k, v] of form) {
        out[k] = typeof v === "string" ? v : { name: v.name, size: v.size, text: await v.text() };
      }
      return out;
    }
    return raw.length > 0 ? (JSON.parse(raw.toString()) as Record<string, unknown>) : {};
  };

  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      void (async () => {
        const file = /^\/file\/bot([^/]+)\/(.+)$/.exec(new URL(req.url ?? "/", "http://x").pathname);
        if (file) {
          res.writeHead(file[1] === TG_TOKEN ? 200 : 401);
          return res.end(file[1] === TG_TOKEN ? `contents of ${file[2]}` : "");
        }
        const m = /^\/bot([^/]+)\/(\w+)$/.exec(new URL(req.url ?? "/", "http://x").pathname);
        if (!m?.[1] || !m[2]) return send(res, 404, { ok: false, error_code: 404, description: "Not Found" });
        const [, token, method] = m;
        if (token !== TG_TOKEN) return send(res, 401, { ok: false, error_code: 401, description: "Unauthorized" });
        const body = await readBody(req, Buffer.concat(chunks));
        calls.push({ method, body });
        const fail = failures.get(method)?.shift();
        if (fail) {
          return send(res, fail.code, {
            ok: false,
            error_code: fail.code,
            description: fail.description,
            ...(fail.retryAfter === undefined ? {} : { parameters: { retry_after: fail.retryAfter } }),
          });
        }
        switch (method) {
          case "getMe":
            return ok(res, { id: 123456, is_bot: true, first_name: "Smarty", username: "smarty_bot" });
          case "getUpdates": {
            // Asking from an offset confirms (forgets) every earlier update, as Telegram does.
            const offset = typeof body.offset === "number" ? body.offset : 0;
            queue = queue.filter((u) => (u.update_id as number) >= offset);
            const timeout = typeof body.timeout === "number" ? body.timeout : 0;
            if (queue.length > 0 || timeout === 0) return ok(res, queue);
            const answer = () => {
              polls.delete(answer);
              clearTimeout(timer);
              ok(res, queue);
            };
            const timer = setTimeout(answer, timeout * 1000);
            polls.add(answer);
            res.on("close", () => {
              polls.delete(answer);
              clearTimeout(timer);
            });
            return;
          }
          case "sendMessage":
          case "sendPhoto":
          case "sendDocument":
            messageId += 1;
            return ok(res, { message_id: messageId, chat: { id: Number(body.chat_id) }, date: 1 });
          case "editMessageText":
            return ok(res, { message_id: body.message_id });
          case "getFile":
            return ok(res, { file_id: body.file_id, file_path: `documents/${String(body.file_id)}.txt` });
          case "answerCallbackQuery":
            return ok(res, true);
          default:
            return send(res, 404, { ok: false, error_code: 404, description: "Not Found: method not found" });
        }
      })().catch((err: unknown) => send(res, 500, { ok: false, error_code: 500, description: String(err) }));
    });
  });

  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    apiBase: url,
    calls,
    update: (u) => {
      const id = nextId++;
      queue.push({ update_id: id, ...u });
      for (const answer of [...polls]) answer();
      return id;
    },
    pending: () => queue.length,
    waiting: () => polls.size,
    failWith: (method, error, times = 1) => failures.set(method, Array(times).fill(error)),
    close: async () => {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    },
  };
}
