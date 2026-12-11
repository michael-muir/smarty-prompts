// A fake Matrix homeserver for bridge tests (#353): whoami, /sync batches with long polling, idempotent sends,
// joins and leaves, room state, media upload and download, scripted errors. Offline.
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export const MX_TOKEN = "syt_fake_matrix_token_77";
export const MX_SELF = "@smarty:fake.test";

export interface MatrixCall {
  method: string;
  path: string;
  query: Record<string, string>;
  /** The JSON body, or `{bytes, type}` for an upload. */
  body: unknown;
}

/** One `/sync` answer's rooms, as the homeserver sends it (`{join: {...}, invite: {...}}`). */
export type SyncRooms = Record<string, unknown>;

export interface FakeMatrix {
  base: string;
  calls: MatrixCall[];
  /** Queues a sync batch; returns its `next_batch`. */
  batch(rooms: SyncRooms): string;
  /** /sync calls waiting right now. */
  waiting(): number;
  /** Events posted, by room (a txn reused returns the first event and isn't counted twice). */
  sent: { room: string; txn: string; eventId: string; content: Record<string, unknown> }[];
  /** Room state answers for `GET /rooms/{id}/state/{type}/`. */
  state: Map<string, Record<string, Record<string, unknown>>>;
  /** Uploaded (or seeded) files by media id: `mxc://fake.test/<id>`. */
  media: Map<string, Buffer>;
  /** Serve only `/_matrix/media/v3/download` (an older homeserver). */
  legacyMedia: boolean;
  /** The next calls whose path contains `match` fail with this status and body. */
  failWith(match: string, status: number, body: Record<string, unknown>, times?: number): void;
  close(): Promise<void>;
}

export async function startFakeMatrix(): Promise<FakeMatrix> {
  const calls: MatrixCall[] = [];
  const batches: SyncRooms[] = [];
  const polls = new Set<() => void>();
  const sent: FakeMatrix["sent"] = [];
  const txns = new Map<string, string>();
  const state = new Map<string, Record<string, Record<string, unknown>>>();
  const media = new Map<string, Buffer>();
  let api: FakeMatrix | undefined;
  const failures: { match: string; status: number; body: Record<string, unknown>; times: number }[] = [];
  let eventCount = 0;

  const json = (res: ServerResponse, status: number, body: unknown) => {
    if (res.writableEnded || res.destroyed) return;
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const notFound = (res: ServerResponse) => json(res, 404, { errcode: "M_NOT_FOUND", error: "Not found" });

  /** The batch after `since` ("s3" â†’ the 4th), or undefined when there's none yet. */
  const answer = (since: string | undefined): { next_batch: string; rooms: SyncRooms } | undefined => {
    const from = since ? Number(since.slice(1)) : 0;
    const rooms = batches[from];
    if (rooms === undefined) return since ? undefined : { next_batch: "s0", rooms: {} };
    return { next_batch: `s${from + 1}`, rooms };
  };

  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", "http://x");
      const path = url.pathname.split("/").map(decodeURIComponent).join("/");
      const query = Object.fromEntries(url.searchParams);
      const raw = Buffer.concat(chunks);
      const type = req.headers["content-type"] ?? "";
      let body: unknown = {};
      if (path.includes("/media/v3/upload")) body = { bytes: raw.length, type };
      else if (raw.length > 0) body = JSON.parse(raw.toString());
      const method = req.method ?? "GET";
      calls.push({ method, path, query, body });

      if (req.headers.authorization !== `Bearer ${MX_TOKEN}`) {
        return json(res, 401, { errcode: "M_UNKNOWN_TOKEN", error: "Invalid access token" });
      }
      const fail = failures.find((f) => f.times > 0 && path.includes(f.match));
      if (fail) {
        fail.times -= 1;
        return json(res, fail.status, fail.body);
      }

      if (path === "/_matrix/client/v3/account/whoami") return json(res, 200, { user_id: MX_SELF, device_id: "DEV" });

      if (path === "/_matrix/client/v3/sync") {
        const since = query.since;
        const now = answer(since);
        const timeout = Number(query.timeout ?? 0);
        if (now || timeout === 0) return json(res, 200, now ?? { next_batch: since, rooms: {} });
        const done = () => {
          polls.delete(done);
          clearTimeout(timer);
          json(res, 200, answer(since) ?? { next_batch: since, rooms: {} });
        };
        const timer = setTimeout(done, timeout);
        polls.add(done);
        res.on("close", () => {
          polls.delete(done);
          clearTimeout(timer);
        });
        return;
      }

      const send = /^\/_matrix\/client\/v3\/rooms\/([^/]+)\/send\/m\.room\.message\/([^/]+)$/.exec(path);
      if (send?.[1] && send[2] && method === "PUT") {
        const key = `${send[1]}\n${send[2]}`;
        const earlier = txns.get(key);
        if (earlier) return json(res, 200, { event_id: earlier });
        eventCount += 1;
        const eventId = `$e${eventCount}`;
        txns.set(key, eventId);
        sent.push({ room: send[1], txn: send[2], eventId, content: body as Record<string, unknown> });
        return json(res, 200, { event_id: eventId });
      }

      const member = /^\/_matrix\/client\/v3\/rooms\/([^/]+)\/(join|leave)$/.exec(path);
      if (member?.[1] && method === "POST") return json(res, 200, member[2] === "join" ? { room_id: member[1] } : {});

      const st = /^\/_matrix\/client\/v3\/rooms\/([^/]+)\/state\/([^/]+)\/?$/.exec(path);
      if (st?.[1] && st[2]) {
        const content = state.get(st[1])?.[st[2]];
        return content ? json(res, 200, content) : notFound(res);
      }

      if (path === "/_matrix/media/v3/upload" && method === "POST") {
        const id = `m${media.size + 1}`;
        media.set(id, raw);
        return json(res, 200, { content_uri: `mxc://fake.test/${id}` });
      }
      const dl =
        /^\/_matrix\/(client\/v1|media\/v3)\/media\/download\/([^/]+)\/([^/]+)$|^\/_matrix\/media\/v3\/download\/([^/]+)\/([^/]+)$/.exec(
          path,
        );
      if (dl) {
        const v1 = dl[1] === "client/v1";
        if (v1 && api?.legacyMedia) return json(res, 404, { errcode: "M_UNRECOGNIZED", error: "Unrecognized request" });
        const id = v1 ? dl[3] : dl[5];
        const bytes = id ? media.get(id) : undefined;
        if (!bytes) return notFound(res);
        res.writeHead(200, { "content-type": "application/octet-stream" });
        return res.end(bytes);
      }
      return json(res, 404, { errcode: "M_UNRECOGNIZED", error: "Unrecognized request" });
    });
  });

  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  api = {
    base,
    calls,
    sent,
    state,
    media,
    legacyMedia: false,
    batch: (rooms) => {
      batches.push(rooms);
      for (const done of [...polls]) done();
      return `s${batches.length}`;
    },
    waiting: () => polls.size,
    failWith: (match, status, body, times = 1) => failures.push({ match, status, body, times }),
    close: async () => {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    },
  };
  return api;
}
