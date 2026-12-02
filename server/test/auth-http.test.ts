// Accounts over HTTP (#160): setup, sign-in with a cookie or a device token, pairing, revoking, and local mode.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AuthStore } from "../src/auth/store.ts";
import { BotRegistry } from "../src/bots.ts";
import { LocalFolderComputers } from "../src/computer.ts";
import { Gateway } from "../src/gateway.ts";
import { createHttpServer } from "../src/http.ts";
import { Credentials, MemoryKeyStore } from "../src/keys.ts";
import { FakeProvider } from "../src/providers/fake.ts";
import type { ProviderRegistry } from "../src/providers/index.ts";
import { TranscriptStore } from "../src/transcript.ts";
import type { ProviderId } from "../src/types.ts";

const PASSWORD = "correct horse battery";

async function withGateway(
  opts: { token?: string },
  run: (base: string, auth: AuthStore) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "smarty-auth-http-"));
  const auth = new AuthStore(":memory:");
  let server: Server | undefined;
  const logs: string[] = [];
  const original = { log: console.log, warn: console.warn, error: console.error };
  for (const k of ["log", "warn", "error"] as const) console[k] = (...a: unknown[]) => void logs.push(a.join(" "));
  try {
    const bots = new BotRegistry(dir, [
      { id: "nova", name: "Nova", provider: "fake", avatar: { shape: "circle", color: "amber" } },
    ]);
    const store = new TranscriptStore(dir);
    const providers: ProviderRegistry = new Map<ProviderId, FakeProvider>([["fake", new FakeProvider(1)]]);
    const gateway = new Gateway(bots, store, providers, new LocalFolderComputers(dir));
    server = createHttpServer({
      gateway,
      bots,
      store,
      providers,
      credentials: new Credentials(new MemoryKeyStore(), {}),
      auth,
      heartbeatMs: 50,
      ...(opts.token ? { token: opts.token } : {}),
    });
    const s = server;
    await new Promise<void>((done) => s.listen(0, "127.0.0.1", done));
    await run(`http://127.0.0.1:${(s.address() as AddressInfo).port}`, auth);
  } finally {
    Object.assign(console, original);
    if (server) {
      const s = server;
      s.closeAllConnections();
      await new Promise<void>((done) => s.close(() => done()));
    }
    auth.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
  // Secrets never reach the logs.
  assert.ok(!logs.some((l) => l.includes(PASSWORD)), "a password was logged");
}

const json = (body: unknown, headers: Record<string, string> = {}) => ({
  method: "POST",
  headers: { "content-type": "application/json", ...headers },
  body: JSON.stringify(body),
});

function cookieFrom(res: Response): string {
  const set = res.headers.get("set-cookie") ?? "";
  const m = /sp_session=([^;]*)/.exec(set);
  assert.ok(m, "a session cookie was set");
  return `sp_session=${m[1]}`;
}

test("auth http: setup makes the account once and signs in with a strict, HttpOnly cookie", async () => {
  await withGateway({}, async (base, auth) => {
    assert.equal((await fetch(`${base}/api/v1/auth/setup`, json({ name: "Mia", password: "short" }))).status, 400);
    const made = await fetch(`${base}/api/v1/auth/setup`, json({ name: "Mia", password: PASSWORD }));
    assert.equal(made.status, 201);
    const set = made.headers.get("set-cookie") ?? "";
    assert.match(set, /HttpOnly/);
    assert.match(set, /SameSite=Strict/);
    assert.doesNotMatch(set, /Secure/, "plain loopback HTTP");
    assert.equal(auth.hasAccount(), true);
    assert.equal((await fetch(`${base}/api/v1/auth/setup`, json({ name: "Bo", password: PASSWORD }))).status, 409);
    // With an account, the open loopback gateway is closed.
    assert.equal((await fetch(`${base}/api/v1/bots`)).status, 401);
    const cookie = cookieFrom(made);
    assert.equal((await fetch(`${base}/api/v1/bots`, { headers: { cookie } })).status, 200);
    const me = (await (await fetch(`${base}/api/v1/auth/me`, { headers: { cookie } })).json()) as {
      account: { name: string };
    };
    assert.equal(me.account.name, "Mia");
  });
});

test("auth http: sign-in by cookie or device token; changes by cookie need the header; same error for any miss", async () => {
  await withGateway({}, async (base) => {
    await fetch(`${base}/api/v1/auth/setup`, json({ name: "Mia", password: PASSWORD }));
    const wrongName = await fetch(`${base}/api/v1/auth/sign-in`, json({ name: "Nobody", password: PASSWORD }));
    const wrongPw = await fetch(`${base}/api/v1/auth/sign-in`, json({ name: "Mia", password: "nope nope nope" }));
    assert.equal(wrongName.status, 401);
    assert.deepEqual(await wrongName.json(), await wrongPw.json());
    const signed = await fetch(`${base}/api/v1/auth/sign-in`, json({ name: "mia", password: PASSWORD }));
    const cookie = cookieFrom(signed);
    const patch = { method: "PATCH", body: JSON.stringify({ name: "Nova 2" }) };
    const bare = await fetch(`${base}/api/v1/bots/nova`, {
      ...patch,
      headers: { cookie, "content-type": "application/json" },
    });
    assert.equal(bare.status, 403);
    const ok = await fetch(`${base}/api/v1/bots/nova`, {
      ...patch,
      headers: { cookie, "content-type": "application/json", "x-smartyprompts": "1" },
    });
    assert.equal(ok.status, 200);
    const dev = await fetch(
      `${base}/api/v1/auth/sign-in`,
      json({ name: "Mia", password: PASSWORD, device: { label: "Phone", platform: "ios" } }),
    );
    const { token, deviceId } = (await dev.json()) as { token: string; deviceId: string };
    assert.equal(dev.headers.get("set-cookie"), null);
    const auth = { authorization: `Bearer ${token}` };
    assert.equal((await fetch(`${base}/api/v1/bots`, { headers: auth })).status, 200);
    const devices = (await (await fetch(`${base}/api/v1/devices`, { headers: auth })).json()) as {
      id: string;
      current: boolean;
    }[];
    assert.deepEqual(
      devices.map((x) => [x.id, x.current]),
      [[deviceId, true]],
    );
    const out = await fetch(`${base}/api/v1/auth/sign-out`, { method: "POST", headers: auth });
    assert.equal(out.status, 204);
    assert.equal((await fetch(`${base}/api/v1/bots`, { headers: auth })).status, 401);
  });
});

test("auth http: too many wrong passwords wait before the next try", async () => {
  await withGateway({}, async (base) => {
    await fetch(`${base}/api/v1/auth/setup`, json({ name: "Mia", password: PASSWORD }));
    for (let i = 0; i < 5; i++) {
      assert.equal((await fetch(`${base}/api/v1/auth/sign-in`, json({ name: "Mia", password: "x" }))).status, 401);
    }
    const limited = await fetch(`${base}/api/v1/auth/sign-in`, json({ name: "Mia", password: PASSWORD }));
    assert.equal(limited.status, 429);
  });
});

test("auth http: the launch token pairs a device with no account; removing it ends its live stream", async () => {
  await withGateway({ token: "launch" }, async (base, auth) => {
    const launch = { authorization: "Bearer launch" };
    assert.equal((await fetch(`${base}/api/v1/pairing`, { method: "POST" })).status, 401);
    const offer = (await (await fetch(`${base}/api/v1/pairing`, { method: "POST", headers: launch })).json()) as {
      code: string;
      url: string;
    };
    assert.match(offer.url, /^smartyprompts:\/\/pair\?gateway=http%3A%2F%2F127\.0\.0\.1%3A\d+&code=[A-Z2-9]{8}$/);
    const redeemed = await fetch(
      `${base}/api/v1/pairing/redeem`,
      json({ code: offer.code, label: "Tab", platform: "web" }),
    );
    const { token, deviceId } = (await redeemed.json()) as { token: string; deviceId: string };
    const again = await fetch(`${base}/api/v1/pairing/redeem`, json({ code: offer.code, label: "x", platform: "web" }));
    assert.equal(again.status, 400);
    assert.equal(auth.hasAccount(), false);

    // A paired device works in local mode (no account), and its stream ends when it's removed.
    const device = { authorization: `Bearer ${token}` };
    const stream = await fetch(`${base}/api/v1/bots/nova/events`, { headers: device });
    assert.equal(stream.status, 200);
    const reader = stream.body?.getReader();
    assert.ok(reader);
    await reader.read();
    const removed = await fetch(`${base}/api/v1/devices/${deviceId}`, { method: "DELETE", headers: launch });
    assert.equal(removed.status, 204);
    const ended = await (async () => {
      try {
        for (;;) if ((await reader.read()).done) return true;
      } catch {
        return true;
      }
    })();
    assert.equal(ended, true);
    assert.equal((await fetch(`${base}/api/v1/bots`, { headers: device })).status, 401);
  });
});

test("auth http: /health needs credentials, as the app expects: it tells a gateway that isn't its own", async () => {
  await withGateway({ token: "launch" }, async (base) => {
    assert.equal((await fetch(`${base}/health`, { headers: { authorization: "Bearer nope" } })).status, 401);
    assert.equal((await fetch(`${base}/health`)).status, 401);
    assert.equal((await fetch(`${base}/health`, { headers: { authorization: "Bearer launch" } })).status, 200);
  });
});

test("phone app (issue 176): its origin gets CORS with a device token; a cookie from it is refused", async () => {
  await withGateway({ token: "launch" }, async (base) => {
    const origin = "capacitor://localhost";
    const pre = await fetch(`${base}/api/v1/bots`, {
      method: "OPTIONS",
      headers: { origin, "access-control-request-method": "GET" },
    });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get("access-control-allow-origin"), origin);
    assert.match(pre.headers.get("access-control-allow-headers") ?? "", /authorization/);

    const offer = (await (
      await fetch(`${base}/api/v1/pairing`, { method: "POST", headers: { authorization: "Bearer launch" } })
    ).json()) as { code: string };
    const redeemed = await fetch(
      `${base}/api/v1/pairing/redeem`,
      json({ code: offer.code, label: "Phone", platform: "android" }, { origin }),
    );
    assert.equal(redeemed.status, 200);
    const { token } = (await redeemed.json()) as { token: string };

    const ok = await fetch(`${base}/api/v1/bots`, { headers: { origin, authorization: `Bearer ${token}` } });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("access-control-allow-origin"), origin);
    assert.equal((await fetch(`${base}/api/v1/bots`, { headers: { origin } })).status, 401);
    const cookie = await fetch(`${base}/api/v1/bots`, { headers: { origin, cookie: "sp_session=x" } });
    assert.equal(cookie.status, 403);
    // Any other site is still refused.
    const other = await fetch(`${base}/api/v1/bots`, {
      headers: { origin: "https://evil.example", authorization: `Bearer ${token}` },
    });
    assert.equal(other.status, 403);
  });
});
