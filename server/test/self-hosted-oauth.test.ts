// Sign-ins on a self-hosted gateway (#306), offline: Google (emulate.dev), Microsoft and an MCP server (our
// emulators) come back to <GATEWAY_PUBLIC_URL>/oauth/callback on the main listener; a sign-in is bound to the person
// who started it and expires; Microsoft offers a device code, Google doesn't.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createEmulator } from "emulate";
import { AuthStore } from "../src/auth/store.ts";
import { BotRegistry } from "../src/bots.ts";
import { LocalFolderComputers } from "../src/computer.ts";
import { ConnectorHub } from "../src/connectors/hub.ts";
import { ConnectorStore } from "../src/connectors/store.ts";
import { Gateway } from "../src/gateway.ts";
import { createHttpServer } from "../src/http.ts";
import { ApiSourceStore } from "../src/integrations/api-sources.ts";
import { CatalogConnectionStore } from "../src/integrations/catalog-store.ts";
import { GOOGLE, googleUrlsAt } from "../src/integrations/own-app/google.ts";
import { MICROSOFT, microsoftUrlsAt } from "../src/integrations/own-app/microsoft.ts";
import { OwnAppIntegrations } from "../src/integrations/own-app/provider.ts";
import { OwnAppStore } from "../src/integrations/own-app/store.ts";
import { integrationRoute } from "../src/integrations/routes.ts";
import { Credentials, MemoryKeyStore } from "../src/keys.ts";
import { FakeProvider } from "../src/providers/fake.ts";
import type { ProviderRegistry } from "../src/providers/index.ts";
import { MemorySecretStore } from "../src/secrets.ts";
import { TranscriptStore } from "../src/transcript.ts";
import type { ProviderId } from "../src/types.ts";
import { startMicrosoftEmulator } from "./emulators/microsoft/server.ts";
import { startOAuthServer } from "./support/mcp-oauth-server.ts";

const PUBLIC = "https://bots.example.com";
const CALLBACK = `${PUBLIC}/oauth/callback`;
const GOOGLE_USER = "mia@example.com";
const MS_CLIENT = "6f1c2b9e-0000-4000-8000-00000000c1d0";

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "smarty-self-oauth-"));
  const secrets = new MemorySecretStore();
  const ownAppStore = new OwnAppStore(dir, secrets);
  const connectorStore = new ConnectorStore(dir, secrets);
  const auth = new AuthStore(":memory:");
  let now = Date.now();
  const google = await createEmulator({
    service: "google",
    port: 0,
    seed: {
      google: {
        users: [{ email: GOOGLE_USER, name: "Mia" }],
        oauth_clients: [
          { client_id: "mia-web.apps.googleusercontent.com", client_secret: "GOCSPX-w", redirect_uris: [CALLBACK] },
        ],
      },
    },
  });
  const ms = await startMicrosoftEmulator({
    user: { email: "mia@contoso.com", name: "Mia" },
    clientId: MS_CLIENT,
    redirectUris: [CALLBACK],
  });
  const redirect = () => CALLBACK;
  const g = new OwnAppIntegrations(GOOGLE, {
    store: ownAppStore,
    urls: googleUrlsAt(google.url),
    redirect,
    now: () => now,
  });
  const m = new OwnAppIntegrations(MICROSOFT, {
    store: ownAppStore,
    urls: microsoftUrlsAt(ms.authority, ms.url),
    redirect,
    now: () => now,
  });
  const hub = new ConnectorHub({ store: connectorStore, callbackBase: () => PUBLIC });
  const bots = new BotRegistry(dir, [
    { id: "nova", name: "Nova", provider: "fake", avatar: { shape: "circle", color: "amber" } },
  ]);
  const transcripts = new TranscriptStore(dir);
  const providers: ProviderRegistry = new Map<ProviderId, FakeProvider>([["fake", new FakeProvider(1)]]);
  const server: Server = createHttpServer({
    gateway: new Gateway(bots, transcripts, providers, new LocalFolderComputers(dir)),
    bots,
    store: transcripts,
    providers,
    credentials: new Credentials(new MemoryKeyStore(), {}),
    auth,
    publicUrl: PUBLIC,
    connectors: { store: connectorStore, hub },
    oauthApps: [g, m],
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  const providerMap = new Map([
    ["google", g],
    ["microsoft", m],
  ] as const);
  const route = (by: string | undefined, method: string, rest: string[], body: Record<string, unknown> = {}) =>
    integrationRoute(
      {
        providers: providerMap,
        apiSources: new ApiSourceStore(dir, secrets),
        catalogConnections: new CatalogConnectionStore(dir),
        ownAppStore,
        secrets,
        isBot: () => true,
        ...(by ? { by } : {}),
      },
      method,
      rest,
      new URLSearchParams(),
      async () => body,
      AbortSignal.timeout(10_000),
    );

  /** The browser arriving at the public address, as Caddy passes it on: the public Host, maybe a session cookie. */
  const arrive = (back: string, cookie?: string) =>
    new Promise<{ status: number; page: string }>((resolve, reject) => {
      const u = new URL(back);
      assert.equal(`${u.origin}${u.pathname}`, CALLBACK, "the browser comes back to the public address");
      const req = request(
        {
          host: "127.0.0.1",
          port,
          path: `${u.pathname}${u.search}`,
          headers: { host: u.host, ...(cookie ? { cookie: `sp_session=${cookie}` } : {}) },
        },
        (res) => {
          let page = "";
          res.setEncoding("utf8");
          res.on("data", (c: string) => {
            page += c;
          });
          res.on("end", () => resolve({ status: res.statusCode ?? 0, page }));
        },
      );
      req.on("error", reject);
      req.end();
    });

  return {
    auth,
    google,
    ms,
    g,
    m,
    hub,
    connectorStore,
    ownAppStore,
    route,
    arrive,
    advance: (ms: number) => {
      now += ms;
    },
    close: async () => {
      m.stopDeviceSignIns();
      await google.close();
      await ms.close();
      await new Promise<void>((r) => server.close(() => r()));
      auth.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** The Google emulator's consent page, played by the person: the URL it sends the browser back to. */
async function googleConsent(emulatorUrl: string, authorize: string): Promise<string> {
  const page = await (await fetch(authorize)).text();
  const form = new URLSearchParams();
  for (const m of page.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"\/>/g)) {
    form.set(m[1] ?? "", (m[2] ?? "").replace(/&amp;/g, "&"));
  }
  form.set("email", GOOGLE_USER);
  const r = await fetch(`${emulatorUrl}/o/oauth2/v2/auth/callback`, { method: "POST", body: form, redirect: "manual" });
  const back = r.headers.get("location");
  assert.ok(back, "the emulator sends the browser back");
  return back;
}

/** Microsoft's emulator agrees at once: where it sends the browser. */
async function microsoftConsent(authorize: string): Promise<string> {
  const r = await fetch(authorize, { redirect: "manual" });
  const back = r.headers.get("location");
  assert.ok(back, `authorize answered ${r.status}`);
  return back;
}

const quiet = async <T>(fn: () => Promise<T>): Promise<T> => {
  const original = { log: console.log, warn: console.warn };
  console.log = () => {};
  console.warn = () => {};
  try {
    return await fn();
  } finally {
    console.log = original.log;
    console.warn = original.warn;
  }
};

const MS_APP = { provider: "microsoft", clientId: MS_CLIENT, groups: ["mail"] };

test("self-hosted: Google sign-in returns to the public callback, and the route shows the URL to register", async () => {
  const s = await setup();
  try {
    const sources = await s.route(undefined, "GET", ["sources"]);
    assert.ok(sources);
    const info = (sources.body as { signIn?: { redirects: Record<string, string>; deviceCode: string[] } }).signIn;
    assert.ok(info);
    assert.deepEqual(info.redirects, { google: CALLBACK, microsoft: CALLBACK });
    assert.deepEqual(info.deviceCode, ["microsoft"], "only Microsoft offers a code");

    const r = await s.route(undefined, "POST", ["connect"], {
      app: {
        provider: "google",
        clientId: "mia-web.apps.googleusercontent.com",
        clientSecret: "GOCSPX-w",
        groups: ["mail"],
      },
      account: "Google (work)",
    });
    const step = r?.body as { kind: string; url: string; connection: { id: string } };
    assert.equal(new URL(step.url).searchParams.get("redirect_uri"), CALLBACK);
    const back = await quiet(async () => s.arrive(await googleConsent(s.google.url, step.url)));
    assert.equal(back.status, 200, back.page);
    assert.match(back.page, /Connected to Google \(work\) as mia@example\.com/);
    assert.ok(s.ownAppStore.tokens(step.connection.id)?.accessToken);
  } finally {
    await s.close();
  }
});

test("self-hosted: Microsoft sign-in returns to the public callback", async () => {
  const s = await setup();
  try {
    const r = await s.route(undefined, "POST", ["connect"], { app: MS_APP, account: "Microsoft" });
    const step = r?.body as { url: string; connection: { id: string } };
    const back = await quiet(async () => s.arrive(await microsoftConsent(step.url)));
    assert.equal(back.status, 200, back.page);
    assert.match(back.page, /Connected to Microsoft as mia@contoso\.com/);
  } finally {
    await s.close();
  }
});

test("self-hosted: a callback from another person's browser is refused and used up; the starter's works", async () => {
  const s = await setup();
  try {
    const mia = s.auth.createAccount("Mia", "h");
    const { token: invite } = s.auth.newInvite(mia.id);
    const bo = s.auth.joinWithInvite(invite, "Bo", "h");
    const miaCookie = s.auth.startCookieSession(mia.id).token;
    const boCookie = s.auth.startCookieSession(bo.id).token;

    const first = (await s.route(mia.id, "POST", ["connect"], { app: MS_APP, account: "Microsoft" }))?.body as {
      url: string;
      connection: { id: string };
    };
    const stolen = await quiet(async () => s.arrive(await microsoftConsent(first.url), boCookie));
    assert.equal(stolen.status, 400);
    assert.match(stolen.page, /started by someone else/);
    assert.equal(s.ownAppStore.tokens(first.connection.id), undefined);
    // The state was used up: Mia's own browser can't replay it either.
    const replay = await quiet(async () => s.arrive(await microsoftConsent(first.url), miaCookie));
    assert.match(replay.page, /expired/);

    const again = (await s.route(mia.id, "POST", ["connections", "microsoft", first.connection.id, "sign-in"]))
      ?.body as { url: string };
    const mine = await quiet(async () => s.arrive(await microsoftConsent(again.url), miaCookie));
    assert.equal(mine.status, 200, mine.page);
  } finally {
    await s.close();
  }
});

test("self-hosted: a sign-in expires after ten minutes", async () => {
  const s = await setup();
  try {
    const step = (await s.route(undefined, "POST", ["connect"], { app: MS_APP, account: "Microsoft" }))?.body as {
      url: string;
    };
    const back = await microsoftConsent(step.url);
    s.advance(10 * 60_000 + 1);
    const late = await quiet(() => s.arrive(back));
    assert.equal(late.status, 400);
    assert.match(late.page, /expired/);
  } finally {
    await s.close();
  }
});

test("self-hosted: an MCP connector's sign-in returns to the public callback, bound to its starter", {
  timeout: 60_000,
}, async () => {
  const s = await setup();
  const oauth = await startOAuthServer();
  try {
    const mia = s.auth.createAccount("Mia", "h");
    const { token: invite } = s.auth.newInvite(mia.id);
    const bo = s.auth.joinWithInvite(invite, "Bo", "h");
    const c = s.connectorStore.create({ name: "Tracker", transport: { kind: "url", url: oauth.mcpUrl } });
    const started = await quiet(() => s.hub.signIn(c, mia.id));
    assert.ok("authorizeUrl" in started);
    assert.equal(new URL(started.authorizeUrl).searchParams.get("redirect_uri"), CALLBACK);
    assert.deepEqual(oauth.registered.at(-1)?.redirect_uris, [CALLBACK], "registered with the public callback");

    const refused = await quiet(async () =>
      s.arrive((await oauth.authorize(started.authorizeUrl)).toString(), s.auth.startCookieSession(bo.id).token),
    );
    assert.equal(refused.status, 400);

    const again = await quiet(() => s.hub.signIn(c, mia.id));
    assert.ok("authorizeUrl" in again);
    const back = await quiet(async () => s.arrive((await oauth.authorize(again.authorizeUrl)).toString()));
    assert.equal(back.status, 200, back.page);
    assert.match(back.page, /Connected to Tracker/);
    await s.hub.close(c.id);
  } finally {
    await oauth.close();
    await s.close();
  }
});

test("self-hosted: Microsoft device-code sign-in, slowing down when told; Google offers none", {
  timeout: 30_000,
}, async () => {
  const s = await setup();
  try {
    const step = (await s.route(undefined, "POST", ["connect"], { app: MS_APP, account: "Microsoft" }))?.body as {
      connection: { id: string };
    };
    const id = step.connection.id;
    const started = await s.route(undefined, "POST", ["connections", "microsoft", id, "device-sign-in"]);
    assert.equal(started?.status, 200);
    const code = started?.body as { userCode: string; verificationUri: string; expiresAt: number };
    assert.equal(code.verificationUri, "https://microsoft.com/devicelogin");
    assert.match(code.userCode, /^[0-9A-F]{8}$/);
    assert.ok(!JSON.stringify(started?.body).includes("device_code"), "the device code stays on the gateway");
    const status = async () =>
      (await s.route(undefined, "GET", ["connections", "microsoft", id, "device-sign-in"]))?.body as {
        status: string;
        message?: string;
      };
    assert.equal((await status()).status, "waiting");

    s.ms.approveDevice(code.userCode);
    const until = Date.now() + 20_000;
    let st = await status();
    while (st.status === "waiting" && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 200));
      st = await status();
    }
    assert.equal(st.status, "done", st.message);
    assert.match(st.message ?? "", /as mia@contoso\.com/);
    assert.equal(s.ms.slowDowns, 1);
    assert.ok(s.ownAppStore.tokens(id)?.refreshToken);

    const g = (
      await s.route(undefined, "POST", ["connect"], {
        app: {
          provider: "google",
          clientId: "mia-web.apps.googleusercontent.com",
          clientSecret: "GOCSPX-w",
          groups: ["mail"],
        },
        account: "Google",
      })
    )?.body as { connection: { id: string } };
    const none = await s.route(undefined, "POST", ["connections", "google", g.connection.id, "device-sign-in"]);
    assert.equal(none?.status, 400);
    assert.match(JSON.stringify(none?.body), /doesn't offer signing in with a code/);
  } finally {
    await s.close();
  }
});
