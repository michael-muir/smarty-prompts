// Tests for resuming the transcript stream: connections dropped mid-stream and during an approval, the backlog
// order, Last-Event-ID, stale connections and backoff.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { type StreamState, SubscriptionError, subscribeTranscript } from "../../packages/client/src/subscribe.ts";
import { TranscriptView } from "../../packages/client/src/transcript-view.ts";
import { BotRegistry } from "../src/bots.ts";
import { LocalFolderComputers } from "../src/computer.ts";
import { Gateway } from "../src/gateway.ts";
import { createHttpServer } from "../src/http.ts";
import { Credentials, MemoryKeyStore } from "../src/keys.ts";
import { FakeProvider } from "../src/providers/fake.ts";
import type { ProviderRegistry } from "../src/providers/index.ts";
import { TranscriptStore } from "../src/transcript.ts";
import type { ProviderId, TranscriptEntry } from "../src/types.ts";

const dirs: string[] = [];
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function listen(server: Server): Promise<string> {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function stop(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
}

async function setup(delayMs: number) {
  const dir = mkdtempSync(join(tmpdir(), "smarty-sse-"));
  dirs.push(dir);
  const bots = new BotRegistry(dir, [
    { id: "nova", name: "Nova", provider: "fake", avatar: { shape: "star", color: "violet" } },
  ]);
  const store = new TranscriptStore(dir);
  const providers: ProviderRegistry = new Map<ProviderId, FakeProvider>([["fake", new FakeProvider(delayMs)]]);
  const gateway = new Gateway(bots, store, providers, new LocalFolderComputers(dir));
  const credentials = new Credentials(new MemoryKeyStore(), {});
  const server = createHttpServer({ gateway, bots, store, providers, credentials });
  const url = await listen(server);
  return { store, gateway, server, url };
}

/** Subscribes a view; records every delivered (id, updatedSeq) so repeats can be detected. */
function follow(url: string) {
  const view = new TranscriptView();
  const delivered: string[] = [];
  const states: StreamState[] = [];
  const controller = new AbortController();
  const done = subscribeTranscript(url, "nova", {
    signal: controller.signal,
    backoff: { initialMs: 20, maxMs: 100 },
    onState: (s) => states.push(s),
    onError: () => {}, // drops are the point of these tests
    onEntry: (e) => {
      delivered.push(`${e.id}@${e.updatedSeq}`);
      view.apply(e);
    },
  });
  return { view, delivered, states, stop: () => controller.abort(), done };
}

async function until(check: () => boolean, ms = 8000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}

const runState = (entries: readonly TranscriptEntry[]) => {
  const run = entries.filter((e) => e.body.kind === "run").at(-1);
  return run?.body.kind === "run" ? run.body.state : undefined;
};

test("connections dropped again and again mid-stream: every entry once, in order", async () => {
  const t = await setup(15);
  const client = follow(t.url);
  try {
    const words = Array.from({ length: 60 }, (_, i) => `word${i}`).join(" ");
    const { done } = await t.gateway.sendMessage("nova", words);
    // Cut every open connection a few times while the reply streams.
    let drops = 0;
    const dropper = setInterval(() => {
      t.server.closeAllConnections();
      drops++;
    }, 120);
    await done;
    clearInterval(dropper);
    assert.ok(drops >= 3, `dropped ${drops} times`);

    const final = t.store.list("nova");
    await until(
      () =>
        runState(client.view.entries()) === "finished" &&
        client.view.cursor === Math.max(...final.map((e) => e.updatedSeq)),
    );
    assert.deepEqual(client.view.entries(), final, "the client's view matches the server's transcript");
    assert.equal(new Set(client.delivered).size, client.delivered.length, "no change was delivered twice");
    assert.ok(client.states.filter((s) => s === "reconnecting").length >= 3);
  } finally {
    client.stop();
    await client.done;
    await stop(t.server);
  }
});

test("a drop while an approval is pending, then an answer: the card and the run finish in the client's view", async () => {
  const t = await setup(1);
  const client = follow(t.url);
  try {
    const { done } = await t.gateway.sendMessage("nova", "/tool");
    await until(() => client.view.entries().some((e) => e.body.kind === "approval"));
    t.server.closeAllConnections();
    const card = client.view.entries().find((e) => e.body.kind === "approval");
    assert.ok(card);
    const answer = await fetch(`${t.url}/bots/nova/approvals/${card.id}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ allow: true }),
    });
    assert.equal(answer.status, 200);
    await done;
    await until(() => runState(client.view.entries()) === "finished");
    const approved = client.view.get(card.id);
    assert.equal(approved?.body.kind === "approval" && approved.body.state, "approved");
    assert.deepEqual(client.view.entries(), t.store.list("nova"));
  } finally {
    client.stop();
    await client.done;
    await stop(t.server);
  }
});

test("resuming after any point in the backlog loses nothing, even when change order differs from conversation order", () => {
  const dir = mkdtempSync(join(tmpdir(), "smarty-sse-"));
  dirs.push(dir);
  const store = new TranscriptStore(dir);
  const a = store.append("nova", { kind: "assistant_text", text: "A", streaming: true });
  store.append("nova", { kind: "user_message", text: "B" });
  store.append("nova", { kind: "user_message", text: "C" });
  store.update("nova", a.id, () => ({ kind: "assistant_text", text: "A, finished", streaming: false }));

  const stream = store.changedSince("nova", -1);
  assert.deepEqual(
    stream.map((e) => e.updatedSeq),
    [...stream.map((e) => e.updatedSeq)].sort((x, y) => x - y),
    "the stream is in change order",
  );
  for (let cut = 0; cut <= stream.length; cut++) {
    const seen = stream.slice(0, cut);
    const cursor = Math.max(-1, ...seen.map((e) => e.updatedSeq));
    const resumed = store.changedSince("nova", cursor);
    const ids = new Set([...seen, ...resumed].map((e) => e.id));
    assert.equal(ids.size, 3, `cut after ${cut} events: nothing lost`);
  }
});

test("Last-Event-ID resumes a plain EventSource-style client", async () => {
  const t = await setup(1);
  try {
    const { done } = await t.gateway.sendMessage("nova", "hello");
    await done;
    const all = t.store.changedSince("nova");
    const cut = all[1]?.updatedSeq ?? 0;
    const controller = new AbortController();
    const res = await fetch(`${t.url}/bots/nova/events`, {
      headers: { "last-event-id": String(cut) },
      signal: controller.signal,
    });
    assert.ok(res.body);
    const reader = res.body.getReader();
    let text = "";
    while (!text.includes("data:")) {
      const { value, done } = await reader.read();
      if (done) assert.fail("the stream ended before any event");
      text += new TextDecoder().decode(value);
    }
    controller.abort();
    assert.match(text, /^retry: 2000\n/);
    const firstId = Number(/id: (\d+)/.exec(text)?.[1]);
    assert.equal(firstId, all[2]?.updatedSeq, "the stream continues right after Last-Event-ID");
  } finally {
    await stop(t.server);
  }
});

test("the view ignores stale updates and keeps the newest", () => {
  const view = new TranscriptView();
  const base = { id: "x", botId: "nova", seq: 0, createdAt: 0, updatedAt: 0 };
  assert.equal(view.apply({ ...base, updatedSeq: 5, body: { kind: "error", message: "new" } }), true);
  assert.equal(view.apply({ ...base, updatedSeq: 3, body: { kind: "error", message: "old" } }), false);
  assert.deepEqual(view.get("x")?.body, { kind: "error", message: "new" });
  assert.equal(view.cursor, 5);
});

test("a connection that goes silent is replaced", async () => {
  let connections = 0;
  const silent = createServer((_req, res) => {
    connections++;
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(": connected\n\n"); // then nothing, ever
  });
  const url = await listen(silent);
  const controller = new AbortController();
  const done = subscribeTranscript(url, "nova", {
    signal: controller.signal,
    onEntry: () => {},
    staleAfterMs: 150,
    onError: () => {},
    backoff: { initialMs: 10, maxMs: 10 },
  });
  try {
    await until(() => connections >= 3, 3000);
  } finally {
    controller.abort();
    await done;
    await stop(silent);
  }
});

test("retries back off, and a permanent refusal stops with an error", async () => {
  const attempts: number[] = [];
  let status = 503;
  const flaky = createServer((_req, res) => {
    attempts.push(Date.now());
    res.writeHead(status).end("nope");
  });
  const url = await listen(flaky);
  const controller = new AbortController();
  const done = subscribeTranscript(url, "nova", {
    signal: controller.signal,
    onEntry: () => {},
    backoff: { initialMs: 40, maxMs: 160 },
    onError: () => {},
  });
  try {
    await until(() => attempts.length >= 5, 4000);
    const gaps = attempts.slice(1).map((t, i) => t - (attempts[i] ?? t));
    assert.ok((gaps[3] ?? 0) > (gaps[0] ?? 0), `gaps grow: ${gaps.join(", ")}`);
    status = 404;
    await assert.rejects(done, SubscriptionError);
  } finally {
    controller.abort();
    await stop(flaky);
  }
});

/** A server that plays fixed SSE text on each connection, chosen by connection number. */
async function scripted(bodies: string[]) {
  let n = 0;
  const server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(bodies[Math.min(n++, bodies.length - 1)] ?? "");
  });
  return { server, url: await listen(server), connections: () => n };
}

const entryEvent = (updatedSeq: number, sep = "\n") =>
  `id: ${updatedSeq}${sep}data: ${JSON.stringify({ id: `e${updatedSeq}`, botId: "nova", seq: updatedSeq, updatedSeq, createdAt: 0, updatedAt: 0, body: { kind: "error", message: String(updatedSeq) } })}${sep}${sep}`;

test("an error thrown by onEntry stops the subscription and nothing is marked delivered", async () => {
  const s = await scripted([entryEvent(0) + entryEvent(1)]);
  const controller = new AbortController();
  try {
    await assert.rejects(
      subscribeTranscript(s.url, "nova", {
        signal: controller.signal,
        onEntry: (e) => {
          if (e.updatedSeq === 1) throw new Error("renderer bug");
        },
      }),
      /renderer bug/,
    );
    assert.equal(s.connections(), 1, "it didn't quietly reconnect past the entry");
  } finally {
    controller.abort();
    await stop(s.server);
  }
});

test("the state turns to reconnecting as soon as a connection drops", async () => {
  const s = await scripted([entryEvent(0)]);
  const states: StreamState[] = [];
  const controller = new AbortController();
  const done = subscribeTranscript(s.url, "nova", {
    signal: controller.signal,
    onEntry: () => s.server.closeAllConnections(),
    onState: (st) => states.push(st),
    onError: () => {},
    backoff: { initialMs: 5000, maxMs: 5000 },
  });
  try {
    await until(() => states.includes("reconnecting"), 1000);
    assert.deepEqual(states.slice(0, 3), ["connecting", "live", "reconnecting"]);
  } finally {
    controller.abort();
    await done;
    await stop(s.server);
  }
});

test("CRLF line endings work, and a bad event with an id is skipped once", async () => {
  const bad = "id: 1\r\ndata: {not json\r\n\r\n";
  const s = await scripted([entryEvent(0, "\r\n") + bad + entryEvent(2, "\r\n")]);
  const got: number[] = [];
  const errors: unknown[] = [];
  const controller = new AbortController();
  const done = subscribeTranscript(s.url, "nova", {
    signal: controller.signal,
    onEntry: (e) => got.push(e.updatedSeq),
    onError: (err) => errors.push(err),
  });
  try {
    await until(() => got.length === 2, 2000);
    assert.deepEqual(got, [0, 2]);
    assert.equal(errors.length, 1);
  } finally {
    controller.abort();
    await done;
    await stop(s.server);
  }
});

test("EventSource-style reconnects with both ?since= and Last-Event-ID resume from the further one", async () => {
  const t = await setup(1);
  try {
    const { done } = await t.gateway.sendMessage("nova", "hello");
    await done;
    const all = t.store.changedSince("nova");
    const firstEventId = async (query: string, lastEventId?: string) => {
      const controller = new AbortController();
      const res = await fetch(`${t.url}/bots/nova/events${query}`, {
        headers: lastEventId ? { "last-event-id": lastEventId } : {},
        signal: controller.signal,
      });
      assert.ok(res.body);
      const reader = res.body.getReader();
      let text = "";
      while (!text.includes("data:")) {
        const { value, done: ended } = await reader.read();
        if (ended) assert.fail("no event");
        text += new TextDecoder().decode(value);
      }
      controller.abort();
      return Number(/id: (\d+)/.exec(text)?.[1]);
    };
    assert.ok(all.length >= 3);
    assert.equal(
      await firstEventId(`?since=${all[0]?.updatedSeq}`, String(all[1]?.updatedSeq)),
      all[2]?.updatedSeq,
      "Last-Event-ID is further than ?since=, so it wins",
    );
    assert.equal(await firstEventId("?since="), all[0]?.updatedSeq, "an empty since means from the start");
  } finally {
    await stop(t.server);
  }
});
