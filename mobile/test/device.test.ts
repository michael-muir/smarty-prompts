// This phone's pairing (issue 176): kept only through the secure store, redeemed for a token, forgotten on a 401;
// and the mobile Platform's requests carry the token and wait out a dropped connection.
import assert from "node:assert/strict";
import { test } from "node:test";
import { forgetPaired, join, loadPaired, redeem, type SecureStore, savePaired } from "../src/device.ts";
import { tokenFetch } from "../src/mobile-platform.ts";

function memoryStore(): SecureStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    get: async (k) => data.get(k) ?? null,
    set: async (k, v) => void data.set(k, v),
    remove: async (k) => void data.delete(k),
  };
}

test("pairing: saved and read back through the secure store, forgotten on request, damaged reads as none", async () => {
  const store = memoryStore();
  assert.equal(await loadPaired(store), undefined);
  const paired = { gateway: "https://bots.example.com", deviceId: "d1", token: "t".repeat(43) };
  await savePaired(store, paired);
  assert.deepEqual(await loadPaired(store), paired);
  await forgetPaired(store);
  assert.equal(await loadPaired(store), undefined);
  store.data.set("smartyprompts.device", "{broken");
  assert.equal(await loadPaired(store), undefined);
  const failing: SecureStore = {
    get: async () => {
      throw new Error("locked");
    },
    set: async () => {},
    remove: async () => {},
  };
  assert.equal(await loadPaired(failing), undefined);
});

test("pairing: a code is redeemed for a token; the gateway's refusal is shown in its words", async () => {
  const seen: unknown[] = [];
  const ok: typeof fetch = async (input, init) => {
    seen.push([String(input), JSON.parse(String(init?.body))]);
    return new Response(JSON.stringify({ deviceId: "d1", token: "tok" }), { status: 200 });
  };
  assert.deepEqual(await redeem("https://g.example", "ABCD2345", "Phone", "android", ok), {
    gateway: "https://g.example",
    deviceId: "d1",
    token: "tok",
  });
  assert.deepEqual(seen, [
    ["https://g.example/api/v1/pairing/redeem", { code: "ABCD2345", label: "Phone", platform: "android" }],
  ]);
  const no: typeof fetch = async () =>
    new Response(JSON.stringify({ error: "That code isn't valid any more. Make a new one." }), { status: 400 });
  await assert.rejects(redeem("https://g.example", "X", "Phone", "ios", no), /isn't valid any more/);
  const down: typeof fetch = async () => {
    throw new TypeError("fetch failed");
  };
  await assert.rejects(redeem("https://g.example", "X", "Phone", "ios", down), /Couldn't reach/);
});

test("joining a team (#286): an invite link's token, a name and a password become this phone's sign-in", async () => {
  const seen: unknown[] = [];
  const ok: typeof fetch = async (input, init) => {
    seen.push([String(input), JSON.parse(String(init?.body))]);
    return new Response(JSON.stringify({ account: { id: "a1" }, deviceId: "d2", token: "tok2" }), { status: 201 });
  };
  assert.deepEqual(await join("https://g.example", "T", "Bo", "pw pw pw pw", "iPhone", "ios", ok), {
    gateway: "https://g.example",
    deviceId: "d2",
    token: "tok2",
  });
  assert.deepEqual(seen, [
    [
      "https://g.example/api/v1/auth/join",
      { token: "T", name: "Bo", password: "pw pw pw pw", device: { label: "iPhone", platform: "ios" } },
    ],
  ]);
  const used: typeof fetch = async () =>
    new Response(JSON.stringify({ error: "This invite link doesn't work any more." }), { status: 400 });
  await assert.rejects(join("https://g.example", "T", "Bo", "x", "Phone", "ios", used), /doesn't work any more/);
});

test("requests from the phone carry its token and never a cookie", async () => {
  let seen: RequestInit | undefined;
  const base: typeof fetch = async (_i, init) => {
    seen = init;
    return new Response("[]");
  };
  await tokenFetch("tok", base)("https://g.example/bots", { headers: { accept: "application/json" } });
  assert.equal(new Headers(seen?.headers).get("authorization"), "Bearer tok");
  assert.equal(seen?.credentials, "omit");
});
