// The sandbox provider registry (#170), offline: each bot's choice, moves that keep files (local and the Boat
// emulator), the plain error for a missing key, and a failed move leaving the bot where it was.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { BoatBackend } from "../src/sandbox/boat.ts";
import { DaytonaBackend } from "../src/sandbox/daytona.ts";
import { LocalSandboxProvider } from "../src/sandbox/local.ts";
import { SandboxChoiceError, SandboxRegistry, sandboxKeyAccount } from "../src/sandbox/registry.ts";
import { RemoteSandboxProvider, SandboxIds } from "../src/sandbox/remote.ts";
import type { SandboxProvider } from "../src/sandbox/types.ts";
import { WorkspaceStore } from "../src/sandbox/workspaces.ts";
import { MemorySecretStore } from "../src/secrets.ts";
import { startBoatEmulator } from "./emulators/boat/server.ts";

const KEY = "boat_registry_key_456";
const emu = await startBoatEmulator({ key: KEY });
const dirs: string[] = [];
after(async () => {
  await emu.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function setup(extra: SandboxProvider[] = []) {
  const dataDir = mkdtempSync(join(tmpdir(), "sandbox-registry-"));
  dirs.push(dataDir);
  const secrets = new MemorySecretStore();
  const store = new WorkspaceStore(dataDir);
  const ids = new SandboxIds(dataDir);
  const local = new LocalSandboxProvider(store);
  const boat = new RemoteSandboxProvider(
    new BoatBackend({ apiKey: () => secrets.get(sandboxKeyAccount("boat")), baseUrl: emu.url, pollMs: 10 }),
    ids,
  );
  // Never reached: Daytona has no key in these tests.
  const daytona = new RemoteSandboxProvider(
    new DaytonaBackend({ apiKey: () => secrets.get(sandboxKeyAccount("daytona")), baseUrl: "http://127.0.0.1:9" }),
    ids,
  );
  const make = () => new SandboxRegistry({ dataDir, secrets, store, providers: [local, boat, daytona, ...extra] });
  return { dataDir, secrets, store, make, reg: make() };
}

const signal = () => AbortSignal.timeout(20_000);

test("registry: local is the default without docker, and a saved choice outlives a restart", async () => {
  const { reg, secrets, make } = setup();
  assert.equal(reg.defaultId, "local");
  assert.equal(reg.choiceOf("nova"), "local");
  assert.deepEqual(
    reg.options().map((o) => [o.id, o.needsKey, o.hasKey]),
    [
      ["local", false, false],
      ["boat", true, false],
      ["daytona", true, false],
    ],
  );
  reg.setKey("boat", KEY);
  assert.equal(secrets.get("sandbox.boat"), KEY);
  assert.equal(reg.options().find((o) => o.id === "boat")?.hasKey, true);
  assert.equal(await reg.choose("nova", "boat", signal()), "boat");
  assert.equal(make().choiceOf("nova"), "boat");
  reg.removeKey("boat");
  assert.equal(secrets.get("sandbox.boat"), undefined);
});

test("registry: moving to Boat and back keeps the bot's files", { timeout: 60_000 }, async () => {
  const { reg, store } = setup();
  reg.setKey("boat", KEY);
  const dir = store.dirOf("mia");
  mkdirSync(join(dir, "notes"), { recursive: true });
  writeFileSync(join(dir, "notes", "plan.txt"), "first draft");

  await reg.choose("mia", "boat", signal());
  const boat = reg.providerOf("mia");
  assert.equal(boat.id, "boat");
  const h = await boat.ensure("mia", signal());
  const there = new TextDecoder().decode(await boat.files.read(h, "notes/plan.txt", signal()));
  assert.equal(there, "first draft");
  await boat.files.write(h, "notes/plan.txt", new TextEncoder().encode("edited on boat"), signal());

  assert.equal(await reg.choose("mia", "local", signal()), "local");
  assert.equal(readFileSync(join(dir, "notes", "plan.txt"), "utf8"), "edited on boat");
});

test("registry: a provider without a key says so plainly, before anything moves", async () => {
  const { reg } = setup();
  await assert.rejects(
    reg.choose("nova", "daytona", signal()),
    (err: Error) =>
      err instanceof SandboxChoiceError &&
      err.message === "Add a Daytona API key in Settings to use Daytona sandboxes.",
  );
  await assert.rejects(reg.choose("nova", "docker", signal()), /isn't available on this gateway/);
  await assert.rejects(reg.choose("nova", "nowhere", signal()), SandboxChoiceError);
  assert.equal(reg.choiceOf("nova"), "local");
});

test("registry: a failed move leaves the bot on its old provider", async () => {
  const broken: SandboxProvider = {
    id: "e2b",
    files: new LocalSandboxProvider(new WorkspaceStore(tmpdir())).files,
    ensure: () => Promise.reject(new Error("vendor down")),
    stop: () => Promise.resolve(),
    destroy: () => Promise.resolve(),
    exec: () => Promise.reject(new Error("vendor down")),
  };
  const { reg, store } = setup([broken]);
  reg.setKey("e2b", "e2b_key");
  mkdirSync(store.dirOf("kai"), { recursive: true });
  writeFileSync(join(store.dirOf("kai"), "keep.txt"), "safe");
  await assert.rejects(reg.choose("kai", "e2b", signal()), /vendor down/);
  assert.equal(reg.choiceOf("kai"), "local");
  assert.equal(readFileSync(join(store.dirOf("kai"), "keep.txt"), "utf8"), "safe");
});
