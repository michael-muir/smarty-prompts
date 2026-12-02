// The sandbox routes (#170): a bot's provider and the vendors' keys over /api/v1, behind the token, keys never sent.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BotRegistry } from "../src/bots.ts";
import { LocalFolderComputers } from "../src/computer.ts";
import { Gateway } from "../src/gateway.ts";
import { createHttpServer } from "../src/http.ts";
import { Credentials, MemoryKeyStore } from "../src/keys.ts";
import { FakeProvider } from "../src/providers/fake.ts";
import type { ProviderRegistry } from "../src/providers/index.ts";
import { BoatBackend } from "../src/sandbox/boat.ts";
import { LocalSandboxProvider } from "../src/sandbox/local.ts";
import { SandboxRegistry, sandboxKeyAccount } from "../src/sandbox/registry.ts";
import { RemoteSandboxProvider, SandboxIds } from "../src/sandbox/remote.ts";
import { WorkspaceStore } from "../src/sandbox/workspaces.ts";
import { MemorySecretStore } from "../src/secrets.ts";
import { TranscriptStore } from "../src/transcript.ts";
import type { ProviderId } from "../src/types.ts";

const TOKEN = "launch-token-for-tests";
const SECRET = "boat_never_sent_789";

test("sandbox routes: choose a provider, save and remove keys, never send a key back", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sandbox-http-"));
  let server: Server | undefined;
  try {
    const bots = new BotRegistry(dir, [
      { id: "nova", name: "Nova", provider: "fake", avatar: { shape: "circle", color: "amber" } },
    ]);
    const store = new TranscriptStore(dir);
    const providers: ProviderRegistry = new Map<ProviderId, FakeProvider>([["fake", new FakeProvider(1)]]);
    const gateway = new Gateway(bots, store, providers, new LocalFolderComputers(dir));
    const secrets = new MemorySecretStore();
    const workspaces = new WorkspaceStore(dir);
    const sandboxes = new SandboxRegistry({
      dataDir: dir,
      secrets,
      store: workspaces,
      providers: [
        new LocalSandboxProvider(workspaces),
        new RemoteSandboxProvider(
          new BoatBackend({ apiKey: () => secrets.get(sandboxKeyAccount("boat")), baseUrl: "http://127.0.0.1:9" }),
          new SandboxIds(dir),
        ),
      ],
    });
    server = createHttpServer({
      gateway,
      bots,
      store,
      providers,
      credentials: new Credentials(new MemoryKeyStore(), {}),
      token: TOKEN,
      sandboxes,
    });
    const s = server;
    await new Promise<void>((done) => s.listen(0, "127.0.0.1", done));
    const base = `http://127.0.0.1:${(s.address() as AddressInfo).port}/api/v1`;
    const bodies: string[] = [];
    const call = async (method: string, path: string, body?: unknown, auth = true) => {
      const res = await fetch(base + path, {
        method,
        headers: { ...(auth ? { authorization: `Bearer ${TOKEN}` } : {}), "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await res.text();
      bodies.push(text);
      return { status: res.status, body: text ? (JSON.parse(text) as unknown) : undefined };
    };

    assert.equal((await call("GET", "/sandboxes", undefined, false)).status, 401);
    assert.equal((await call("PUT", "/sandboxes/boat/key", { key: SECRET }, false)).status, 401);
    assert.equal((await call("GET", "/bots/nova/sandbox", undefined, false)).status, 401);

    assert.deepEqual((await call("GET", "/bots/nova/sandbox")).body, { provider: "local" });
    const missing = await call("PUT", "/bots/nova/sandbox", { provider: "boat" });
    assert.equal(missing.status, 400);
    assert.deepEqual(missing.body, { error: "Add a Boat API key in Settings to use Boat sandboxes." });

    assert.equal((await call("PUT", "/sandboxes/boat/key", { key: "  " })).status, 400);
    assert.equal((await call("PUT", "/sandboxes/local/key", { key: "x" })).status, 400);
    assert.equal((await call("PUT", "/sandboxes/boat/key", { key: SECRET })).status, 204);
    assert.equal(secrets.get("sandbox.boat"), SECRET);
    const list = await call("GET", "/sandboxes");
    assert.deepEqual(list.body, {
      default: "local",
      providers: [
        { id: "local", label: "This computer's folder", needsKey: false, hasKey: false },
        { id: "boat", label: "Boat", needsKey: true, hasKey: true },
      ],
    });

    // Boat can't be reached here: the move fails plainly and the bot stays put.
    const failed = await call("PUT", "/bots/nova/sandbox", { provider: "boat" });
    assert.equal(failed.status, 502);
    assert.deepEqual((await call("GET", "/bots/nova/sandbox")).body, { provider: "local" });
    assert.equal((await call("PUT", "/bots/nova/sandbox", { provider: "local" })).status, 200);
    assert.equal((await call("PUT", "/bots/nova/sandbox", {})).status, 400);

    assert.equal((await call("DELETE", "/sandboxes/boat/key")).status, 204);
    assert.equal(secrets.get("sandbox.boat"), undefined);
    for (const b of bodies) assert.ok(!b.includes(SECRET), b);
  } finally {
    if (server) {
      const s = server;
      s.closeAllConnections();
      await new Promise<void>((done) => s.close(() => done()));
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
