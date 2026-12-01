// A bot's computer over HTTP (#106): its state for the panel, and waking it for the live view. Folder mode has none.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BotRegistry } from "../src/bots.ts";
import { type BotComputer, type ComputerManager, type ContainerState, LocalFolderComputers } from "../src/computer.ts";
import { Gateway } from "../src/gateway.ts";
import { createHttpServer } from "../src/http.ts";
import { Credentials, MemoryKeyStore } from "../src/keys.ts";
import { FakeProvider } from "../src/providers/fake.ts";
import type { ProviderRegistry } from "../src/providers/index.ts";
import { TranscriptStore } from "../src/transcript.ts";
import type { ProviderId } from "../src/types.ts";

/** A container manager in miniature: one state per bot, a fixed desktop. */
class FakeContainers implements ComputerManager {
  states = new Map<string, ContainerState>();
  private readonly folders: LocalFolderComputers;
  constructor(dir: string) {
    this.folders = new LocalFolderComputers(dir);
  }
  ensure(botId: string): Promise<BotComputer> {
    return this.folders.ensure(botId);
  }
  remove(botId: string): Promise<void> {
    return this.folders.remove(botId);
  }
  async status(botId: string): Promise<ContainerState> {
    return this.states.get(botId) ?? "absent";
  }
  async desktop(botId: string): Promise<{ port: number; password: string }> {
    this.states.set(botId, "awake");
    return { port: 41234, password: "Pw3dEf7h" };
  }
  /** Reading only: a status check must never wake or make anything. */
  async desktopInfo(botId: string): Promise<{ port: number; password: string } | undefined> {
    this.reads++;
    return this.states.get(botId) === "awake" ? { port: 41234, password: "Pw3dEf7h" } : undefined;
  }
  reads = 0;
}

async function setup(computers: ComputerManager | undefined) {
  const dir = mkdtempSync(join(tmpdir(), "smarty-bot-computer-"));
  const bots = new BotRegistry(dir, [
    { id: "nova", name: "Nova", provider: "fake", avatar: { shape: "circle", color: "amber" } },
  ]);
  const store = new TranscriptStore(dir);
  const providers: ProviderRegistry = new Map<ProviderId, FakeProvider>([["fake", new FakeProvider(1)]]);
  const gateway = new Gateway(bots, store, providers, computers ?? new LocalFolderComputers(dir));
  const server = createHttpServer({
    gateway,
    bots,
    store,
    providers,
    credentials: new Credentials(new MemoryKeyStore(), {}),
    ...(computers ? { computers } : {}),
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, path: string) => (await fetch(url + path, { method })).json() as Promise<unknown>;
  return {
    call,
    close: async () => {
      await new Promise<void>((r) => server.close(() => r()));
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}

test("bot computer: absent, then woken with its desktop; asleep shows no desktop", async () => {
  const containers = new FakeContainers(mkdtempSync(join(tmpdir(), "smarty-fake-containers-")));
  const t = await setup(containers);
  try {
    assert.deepEqual(await t.call("GET", "/bots/nova/computer"), { kind: "container", state: "absent" });
    assert.deepEqual(await t.call("POST", "/bots/nova/computer/wake"), {
      kind: "container",
      state: "awake",
      desktop: { url: "ws://127.0.0.1:41234", password: "Pw3dEf7h" },
    });
    // A status check of a running computer reads its desktop without waking or remaking anything.
    assert.deepEqual(await t.call("GET", "/bots/nova/computer"), {
      kind: "container",
      state: "awake",
      desktop: { url: "ws://127.0.0.1:41234", password: "Pw3dEf7h" },
    });
    assert.equal(containers.reads, 1);
    containers.states.set("nova", "asleep");
    assert.deepEqual(await t.call("GET", "/bots/nova/computer"), { kind: "container", state: "asleep" });
  } finally {
    await t.close();
  }
});

test("bot computer: a plain folder has no desktop", async () => {
  const t = await setup(undefined);
  try {
    assert.deepEqual(await t.call("GET", "/bots/nova/computer"), { kind: "folder" });
    assert.deepEqual(await t.call("POST", "/bots/nova/computer/wake"), { kind: "folder" });
  } finally {
    await t.close();
  }
});
