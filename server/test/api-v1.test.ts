// The versioned API (#159): /api/v1 paths match today's, the web app's files at /, and where the gateway may listen.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkBind } from "../src/bind.ts";
import { BotRegistry } from "../src/bots.ts";
import { LocalFolderComputers } from "../src/computer.ts";
import { Gateway } from "../src/gateway.ts";
import { createHttpServer } from "../src/http.ts";
import { Credentials, MemoryKeyStore } from "../src/keys.ts";
import { FakeProvider } from "../src/providers/fake.ts";
import type { ProviderRegistry } from "../src/providers/index.ts";
import { TranscriptStore } from "../src/transcript.ts";
import type { ProviderId } from "../src/types.ts";
import { apiPath, webFile } from "../src/web-static.ts";

async function withGateway(
  opts: { token?: string; web?: boolean },
  run: (base: string, webDir: string) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "smarty-api-v1-"));
  let server: Server | undefined;
  try {
    const webDir = join(dir, "web");
    mkdirSync(join(webDir, "assets"), { recursive: true });
    writeFileSync(join(webDir, "index.html"), "<!doctype html><title>placeholder</title>");
    writeFileSync(join(webDir, "assets", "app.js"), "console.log(1);");
    writeFileSync(join(dir, "secret.txt"), "not for the web");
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
      ...(opts.token ? { token: opts.token } : {}),
      ...(opts.web ? { webDir } : {}),
    });
    const s = server;
    await new Promise<void>((done) => s.listen(0, "127.0.0.1", done));
    await run(`http://127.0.0.1:${(s.address() as AddressInfo).port}`, webDir);
  } finally {
    if (server) {
      const s = server;
      s.closeAllConnections();
      await new Promise<void>((done) => s.close(() => done()));
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

test("api v1: the prefix names the same route, and only the whole prefix", () => {
  assert.equal(apiPath("/api/v1/bots"), "/bots");
  assert.equal(apiPath("/api/v1"), "/");
  assert.equal(apiPath("/api/v1/bots/nova/events"), "/bots/nova/events");
  assert.equal(apiPath("/bots"), "/bots");
  assert.equal(apiPath("/api/v10/bots"), "/api/v10/bots");
});

test("api v1: /api/v1 paths answer as today's paths do", async () => {
  await withGateway({}, async (base) => {
    for (const path of ["/health", "/bots"]) {
      const old = await fetch(base + path);
      const v1 = await fetch(`${base}/api/v1${path}`);
      assert.equal(v1.status, 200);
      assert.equal(old.status, 200);
      assert.deepEqual(await v1.json(), await old.json());
    }
    assert.equal((await fetch(`${base}/api/v1/nothing-here`)).status, 404);
  });
});

test("api v1: the token is needed under /api/v1 too", async () => {
  await withGateway({ token: "t0ken" }, async (base) => {
    assert.equal((await fetch(`${base}/api/v1/bots`)).status, 401);
    const ok = await fetch(`${base}/api/v1/bots`, { headers: { authorization: "Bearer t0ken" } });
    assert.equal(ok.status, 200);
  });
});

test("web: the web app's files come from / without a token; the API still needs one", async () => {
  await withGateway({ token: "t0ken", web: true }, async (base) => {
    const index = await fetch(`${base}/`);
    assert.equal(index.status, 200);
    assert.match(index.headers.get("content-type") ?? "", /text\/html/);
    assert.match(index.headers.get("content-security-policy") ?? "", /default-src 'self'/);
    assert.match(await index.text(), /placeholder/);
    const js = await fetch(`${base}/assets/app.js`);
    assert.equal(js.status, 200);
    assert.match(js.headers.get("content-type") ?? "", /javascript/);
    await js.text();
    assert.equal((await fetch(`${base}/bots`)).status, 401);
    assert.equal((await fetch(`${base}/missing.js`)).status, 401, "a missing file falls through to the API");
    assert.equal((await fetch(`${base}/%2e%2e/secret.txt`)).status, 401, "nothing outside the folder");
  });
});

test("web: without a web build, / is the API's 404", async () => {
  await withGateway({}, async (base) => {
    assert.equal((await fetch(`${base}/`)).status, 404);
  });
});

test("web: which requests are file requests", () => {
  const root = join(tmpdir(), "web");
  assert.equal(webFile("GET", "/", root), join(root, "index.html"));
  assert.equal(webFile("HEAD", "/assets/app.js", root), join(root, "assets", "app.js"));
  assert.equal(webFile("POST", "/", root), undefined);
  assert.equal(webFile("GET", "/bots", root), undefined);
  assert.equal(webFile("GET", "/api/v1/x.js", root), undefined);
  assert.equal(webFile("GET", "/../secret.txt", root), undefined);
  assert.equal(webFile("GET", "/%2e%2e/secret.txt", root), undefined);
  assert.equal(webFile("GET", "/%E0%A4%A.js", root), undefined);
});

test("bind: loopback is fine; anywhere else needs a token", () => {
  assert.equal(checkBind("127.0.0.1", undefined), undefined);
  assert.equal(checkBind("::1", undefined), undefined);
  assert.match(checkBind("0.0.0.0", undefined) ?? "", /GATEWAY_TOKEN/);
  assert.equal(checkBind("0.0.0.0", "t0ken"), undefined);
});
