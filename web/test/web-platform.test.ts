// The web Platform (issue 175): every request carries the session cookie mode and the CSRF header; desktop-only
// calls say so; a 401 goes back to signing in; settings survive a browser that won't store them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_SETTINGS } from "../../packages/contracts/src/settings.ts";
import { browserSettings, sessionFetch, webPlatform } from "../src/web-platform.ts";

type Seen = { url: string; credentials: RequestCredentials | undefined; csrf: string | null };

function fakeFetch(seen: Seen[], status = 200, body: unknown = []): typeof fetch {
  return async (input, init) => {
    seen.push({
      url: String(input),
      credentials: init?.credentials,
      csrf: new Headers(init?.headers).get("x-smartyprompts"),
    });
    return new Response(JSON.stringify(body), { status });
  };
}

test("web: requests go same-origin with the session cookie and the X-SmartyPrompts header", async () => {
  const seen: Seen[] = [];
  await sessionFetch(fakeFetch(seen))("https://bots.example/bots", { headers: { accept: "application/json" } });
  assert.deepEqual(seen, [{ url: "https://bots.example/bots", credentials: "same-origin", csrf: "1" }]);
});

test("web: gateway calls run on the client; desktop-only calls say they need the app; a 401 signs out", async () => {
  const seen: Seen[] = [];
  let signedOut = 0;
  const p = webPlatform({
    baseUrl: "https://bots.example",
    version: "1.0.0",
    storage: undefined,
    onSignedOut: () => signedOut++,
    fetch: fakeFetch(seen),
  });
  assert.equal(p.kind, "web");
  assert.equal(p.updates, undefined);
  assert.equal(p.window, undefined);
  assert.deepEqual(await p.gateway.call("listBots"), { ok: true, value: [] });
  assert.equal(seen[0]?.url, "https://bots.example/bots");
  assert.equal(seen[0]?.csrf, "1");
  const local = await p.gateway.call("localGrants");
  assert.equal(local.ok, false);
  assert.match(local.ok ? "" : local.error.message, /desktop app/);

  const gone = webPlatform({
    baseUrl: "https://bots.example",
    version: "1.0.0",
    storage: undefined,
    onSignedOut: () => signedOut++,
    fetch: fakeFetch([], 401, { error: "Unauthorized" }),
  });
  const r = await gone.gateway.call("listBots");
  assert.equal(r.ok, false);
  assert.equal(signedOut, 1);
});

test("web: settings live in the browser, and a storage that throws only loses them on reload", async () => {
  const kept = new Map<string, string>();
  const store = browserSettings({ getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v) });
  assert.equal((await store.get()).onboarded, true, "a browser has nothing to set up");
  await store.set({ theme: "light" });
  assert.equal((await store.get()).theme, "light");

  const broken = browserSettings({
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("blocked");
    },
  });
  assert.deepEqual(await broken.get(), { ...DEFAULT_SETTINGS, onboarded: true });
  assert.equal((await broken.set({ theme: "dark" })).theme, "dark");
});
