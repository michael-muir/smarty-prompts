// Sleep for bot computers (#29): idle containers are stopped after the user's setting, never one in use or mid-run;
// the setting is saved and checked; the routes read and change it, and the live view's touch keeps a computer awake.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { BotRegistry } from "../src/bots.ts";
import { type BotComputer, type ComputerManager, LocalFolderComputers } from "../src/computer.ts";
import { ContainerCli, type RunResult } from "../src/container/runtime.ts";
import { ComputerSettingsStore, SleepWatch } from "../src/container/sleep.ts";
import { Gateway } from "../src/gateway.ts";
import { createHttpServer } from "../src/http.ts";
import { Credentials, MemoryKeyStore } from "../src/keys.ts";
import { FakeProvider } from "../src/providers/fake.ts";
import type { ProviderRegistry } from "../src/providers/index.ts";
import { TranscriptStore } from "../src/transcript.ts";
import type { ProviderId } from "../src/types.ts";

const TMP = mkdtempSync(join(tmpdir(), "sleep-test-"));
after(() => rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const MIN = 60_000;

/** A runtime with some bot containers running; records what it stopped. */
function runtime(running: string[]) {
  const stopped: string[] = [];
  const run = async (args: readonly string[]): Promise<RunResult> => {
    if (args[0] === "ps") return { code: 0, stdout: `${running.join("\n")}\n`, stderr: "" };
    if (args[0] === "stop") {
      const name = args[args.length - 1] ?? "";
      stopped.push(name.replace(/^smartyprompts-/, ""));
      return { code: 0, stdout: "", stderr: "" };
    }
    return { code: 1, stdout: "", stderr: "unexpected" };
  };
  return { cli: new ContainerCli({ command: "podman", run }), stopped };
}

function watch(running: string[], dir: string, busy: string[] = []) {
  const { cli, stopped } = runtime(running);
  let clock = 0;
  const settings = new ComputerSettingsStore(dir);
  const w = new SleepWatch({ cli, settings, isBusy: (id) => busy.includes(id), now: () => clock });
  return { w, stopped, settings, tick: (ms: number) => (clock += ms) };
}

test("sleep: an idle computer sleeps after the setting; one used lately or mid-run doesn't", async () => {
  const { w, stopped, tick } = watch(["idle", "recent", "busy"], join(TMP, "a"), ["busy"]);
  w.used("idle");
  w.used("busy");
  tick(25 * MIN);
  w.used("recent");
  tick(6 * MIN); // idle: 31 min (default 30); recent: 6 min; busy: running a long task
  assert.deepEqual(await w.check(), ["idle"]);
  assert.deepEqual(stopped, ["idle"]);
});

test("sleep: one running from before the gateway started gets the full time; never means never", async () => {
  const { w, stopped, settings, tick } = watch(["old"], join(TMP, "b"));
  tick(29 * MIN);
  assert.deepEqual(await w.check(), [], "counted from when the gateway started");
  tick(2 * MIN);
  settings.set({ sleepAfterMinutes: null });
  assert.deepEqual(await w.check(), [], "never");
  settings.set({ sleepAfterMinutes: 15 });
  assert.deepEqual(await w.check(), ["old"]);
  assert.deepEqual(stopped, ["old"]);
});

test("sleep: the setting is saved, read back, and only the offered choices are taken", () => {
  const dir = join(TMP, "c");
  const store = new ComputerSettingsStore(dir);
  assert.deepEqual(store.get(), { sleepAfterMinutes: 30 }, "30 minutes by default");
  store.set({ sleepAfterMinutes: 240 });
  assert.deepEqual(new ComputerSettingsStore(dir).get(), { sleepAfterMinutes: 240 });
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "computer-settings.json"), "utf8")), { sleepAfterMinutes: 240 });
  for (const bad of [0, 5, 31, "30", undefined, -1]) {
    assert.throws(() => store.set({ sleepAfterMinutes: bad }), /must be/);
  }
  store.set({ sleepAfterMinutes: null });
  assert.deepEqual(new ComputerSettingsStore(dir).get(), { sleepAfterMinutes: null });
});

test("sleep: the routes read and change the setting; the live view's touch marks the computer used", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sleep-http-"));
  const used: string[] = [];
  const folders = new LocalFolderComputers(dir);
  const computers: ComputerManager = {
    ensure: (id): Promise<BotComputer> => folders.ensure(id),
    remove: (id) => folders.remove(id),
    used: (id) => used.push(id),
  };
  const bots = new BotRegistry(dir, [
    { id: "nova", name: "Nova", provider: "fake", avatar: { shape: "circle", color: "amber" } },
  ]);
  const store = new TranscriptStore(dir);
  const providers: ProviderRegistry = new Map<ProviderId, FakeProvider>([["fake", new FakeProvider(1)]]);
  const server = createHttpServer({
    gateway: new Gateway(bots, store, providers, computers),
    bots,
    store,
    providers,
    credentials: new Credentials(new MemoryKeyStore(), {}),
    computers,
    computerSettings: new ComputerSettingsStore(dir),
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const get = await fetch(`${url}/computer/settings`);
    assert.deepEqual(await get.json(), { sleepAfterMinutes: 30 });
    const put = await fetch(`${url}/computer/settings`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sleepAfterMinutes: 60 }),
    });
    assert.deepEqual(await put.json(), { sleepAfterMinutes: 60 });
    const bad = await fetch(`${url}/computer/settings`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sleepAfterMinutes: 7 }),
    });
    assert.equal(bad.status, 400);
    const touch = await fetch(`${url}/bots/nova/computer/touch`, { method: "POST" });
    assert.equal(touch.status, 204);
    assert.deepEqual(used, ["nova"]);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("sleep: a run arriving while its computer is being stopped waits for the stop", async () => {
  let release: (() => void) | undefined;
  const run = async (args: readonly string[]): Promise<RunResult> => {
    if (args[0] === "ps") return { code: 0, stdout: "slow\n", stderr: "" };
    await new Promise<void>((r) => {
      release = r;
    });
    return { code: 0, stdout: "", stderr: "" };
  };
  let clock = 0;
  const w = new SleepWatch({
    cli: new ContainerCli({ command: "podman", run }),
    settings: new ComputerSettingsStore(join(TMP, "d")),
    isBusy: () => false,
    now: () => clock,
  });
  clock = 31 * MIN;
  const checking = w.check();
  while (!release) await new Promise((r) => setImmediate(r)); // the stop has begun
  let settled = false;
  const waiting = w.settled("slow").then(() => {
    settled = true;
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(settled, false, "still stopping");
  release();
  await waiting;
  assert.deepEqual(await checking, ["slow"]);
  await w.settled("other");
});
