// A gateway with accounts for the team tests (#283, #284): an owner and people who joined by invite, each with a token.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AuthStore } from "../src/auth/store.ts";
import { BotRegistry } from "../src/bots.ts";
import { LocalFolderComputers } from "../src/computer.ts";
import { Gateway } from "../src/gateway.ts";
import { createHttpServer, type HttpDeps } from "../src/http.ts";
import { Credentials, MemoryKeyStore } from "../src/keys.ts";
import { FakeProvider } from "../src/providers/fake.ts";
import type { ProviderRegistry } from "../src/providers/index.ts";
import { TranscriptStore } from "../src/transcript.ts";
import type { AgentProvider, ProviderId } from "../src/types.ts";

export const PASSWORD = "correct horse battery";

export type TeamGateway = {
  base: string;
  dir: string;
  auth: AuthStore;
  bots: BotRegistry;
  store: TranscriptStore;
  gateway: Gateway;
};

export async function withTeamGateway(
  run: (g: TeamGateway) => Promise<void>,
  extra: (dir: string, bots: BotRegistry) => Partial<HttpDeps> = () => ({}),
  provider: AgentProvider = new FakeProvider(1),
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "smarty-team-"));
  const auth = new AuthStore(":memory:");
  let server: Server | undefined;
  const original = { log: console.log, warn: console.warn, error: console.error };
  const logs: string[] = [];
  for (const k of ["log", "warn", "error"] as const) console[k] = (...a: unknown[]) => void logs.push(a.join(" "));
  try {
    const bots = new BotRegistry(dir, [
      { id: "nova", name: "Nova", provider: "fake", avatar: { shape: "circle", color: "amber" } },
    ]);
    const store = new TranscriptStore(dir);
    const providers: ProviderRegistry = new Map<ProviderId, AgentProvider>([["fake", provider]]);
    const gateway = new Gateway(bots, store, providers, new LocalFolderComputers(dir));
    server = createHttpServer({
      gateway,
      bots,
      store,
      providers,
      credentials: new Credentials(new MemoryKeyStore(), {}),
      auth,
      heartbeatMs: 50,
      ...extra(dir, bots),
    });
    const s = server;
    await new Promise<void>((done) => s.listen(0, "127.0.0.1", done));
    await run({ base: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, dir, auth, bots, store, gateway });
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
  assert.ok(!logs.some((l) => l.includes(PASSWORD)), "a password was logged");
}

export const post = (body: unknown, headers: Record<string, string> = {}) => ({
  method: "POST",
  headers: { "content-type": "application/json", ...headers },
  body: JSON.stringify(body),
});

export type Signed = { id: string; token: string; headers: Record<string, string> };

function signed(id: string, token: string): Signed {
  return { id, token, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } };
}

/** Makes the owner account and signs it in on a device. */
export async function owner(base: string, name = "Mia"): Promise<Signed> {
  assert.equal((await fetch(`${base}/api/v1/auth/setup`, post({ name, password: PASSWORD }))).status, 201);
  const res = await fetch(
    `${base}/api/v1/auth/sign-in`,
    post({ name, password: PASSWORD, device: { label: "Desk", platform: "desktop" } }),
  );
  const body = (await res.json()) as { account: { id: string }; token: string };
  return signed(body.account.id, body.token);
}

/** Has `by` invite someone, who joins on a device. */
export async function member(base: string, by: Signed, name: string): Promise<Signed> {
  const inv = await fetch(`${base}/api/v1/team/invites`, { method: "POST", headers: by.headers });
  assert.equal(inv.status, 201);
  const { token } = (await inv.json()) as { token: string };
  const res = await fetch(
    `${base}/api/v1/auth/join`,
    post({ token, name, password: PASSWORD, device: { label: "Phone", platform: "ios" } }),
  );
  assert.equal(res.status, 201);
  const body = (await res.json()) as { account: { id: string }; token: string };
  return signed(body.account.id, body.token);
}
