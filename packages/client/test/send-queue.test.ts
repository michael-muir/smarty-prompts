// Sends on a flaky network (FR-MO-3): in order, retried while offline, a refusal not retried.
import assert from "node:assert/strict";
import { test } from "node:test";
import { isNetworkError, SendQueue } from "../src/send-queue.ts";

const offline = Object.assign(new Error("offline"), { status: 0 });
const refused = Object.assign(new Error("busy"), { status: 409 });

test("send queue: a send made offline goes once the network is back; later ones wait their turn", async () => {
  let online = false;
  let wake: () => void = () => {};
  const queue = new SendQueue({ waitForNetwork: () => new Promise<void>((r) => (wake = r)) });
  const sent: string[] = [];
  const send = (text: string) => async () => {
    if (!online) throw offline;
    sent.push(text);
    return text;
  };
  const first = queue.run(send("one"));
  const second = queue.run(send("two"));
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(sent, []);
  online = true;
  wake();
  assert.equal(await first, "one");
  assert.equal(await second, "two");
  assert.deepEqual(sent, ["one", "two"]);
});

test("send queue: the gateway's refusal is the answer; the next send still goes", async () => {
  let waits = 0;
  const queue = new SendQueue({
    waitForNetwork: async () => {
      waits++;
    },
  });
  await assert.rejects(
    queue.run(async () => {
      throw refused;
    }),
    /busy/,
  );
  assert.equal(waits, 0);
  assert.equal(await queue.run(async () => "next"), "next");
});

test("send queue: it gives up after its tries, and stops when aborted", async () => {
  const queue = new SendQueue({ waitForNetwork: async () => {}, maxTries: 3 });
  let tries = 0;
  await assert.rejects(
    queue.run(async () => {
      tries++;
      throw offline;
    }),
    /offline/,
  );
  assert.equal(tries, 3);
  const ac = new AbortController();
  ac.abort(new Error("stopped"));
  await assert.rejects(
    queue.run(async () => "x", ac.signal),
    /stopped/,
  );
  assert.equal(isNetworkError(new TypeError("fetch failed")), true);
  assert.equal(isNetworkError(refused), false);
});
