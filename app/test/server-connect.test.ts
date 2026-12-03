// Connecting to a server (issue 161): which addresses are fine, pairing links, the sign-in calls, the token's store,
// and the settings that hold the choice.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkSettingsPatch, parseSettings } from "../../packages/contracts/src/settings.ts";
import {
  checkServerUrl,
  DeviceTokenStore,
  type Encryption,
  joinTeam,
  parsePairLink,
  redeemCode,
  signIn,
} from "../src/main/server-connect.ts";
import { checkWhereChoice } from "../src/shared/ipc.ts";

test("server address: https anywhere, plain http only on this computer or the local network", () => {
  assert.deepEqual(checkServerUrl(" https://bots.example.com/ "), { ok: true, url: "https://bots.example.com" });
  assert.deepEqual(checkServerUrl("http://192.168.1.20:8787"), { ok: true, url: "http://192.168.1.20:8787" });
  assert.equal(checkServerUrl("http://homeserver.local:8787").ok, true);
  assert.equal(checkServerUrl("http://localhost:8787").ok, true);
  assert.equal(checkServerUrl("http://bots.example.com").ok, false);
  assert.equal(checkServerUrl("http://172.32.0.1").ok, false);
  assert.equal(checkServerUrl("ftp://bots.example.com").ok, false);
  assert.equal(checkServerUrl("bots").ok, false);
  assert.equal(checkServerUrl("https://me:pw@bots.example.com").ok, false);
});

test("pairing link: the gateway and code from another device's QR code", () => {
  assert.deepEqual(parsePairLink("smartyprompts://pair?gateway=https%3A%2F%2Fbots.example.com&code=ABCD2345"), {
    url: "https://bots.example.com",
    code: "ABCD2345",
  });
  assert.equal(parsePairLink("https://bots.example.com"), undefined);
  assert.equal(parsePairLink("smartyprompts://pair?code=ABCD2345"), undefined);
});

test("sign-in and pairing post to /api/v1 as a desktop device and return the token; errors carry the server's words", async () => {
  const seen: { url: string; body: unknown }[] = [];
  const fake: typeof fetch = async (input, init) => {
    seen.push({ url: String(input), body: JSON.parse(String(init?.body)) });
    if (String(input).endsWith("/pairing/redeem")) {
      return new Response(JSON.stringify({ error: "That code isn't valid any more." }), { status: 400 });
    }
    return new Response(JSON.stringify({ deviceId: "d1", token: "t".repeat(43), account: {} }), { status: 200 });
  };
  assert.deepEqual(await signIn("https://b.example", "Mia", "pw", "Laptop", fake), {
    deviceId: "d1",
    token: "t".repeat(43),
  });
  await assert.rejects(redeemCode("https://b.example", "ABCD2345", "Laptop", fake), /isn't valid any more/);
  assert.deepEqual(seen, [
    {
      url: "https://b.example/api/v1/auth/sign-in",
      body: { name: "Mia", password: "pw", device: { label: "Laptop", platform: "desktop" } },
    },
    {
      url: "https://b.example/api/v1/pairing/redeem",
      body: { code: "ABCD2345", label: "Laptop", platform: "desktop" },
    },
  ]);
  const notOurs: typeof fetch = async () => new Response("<html>", { status: 200 });
  await assert.rejects(signIn("https://b.example", "Mia", "pw", "Laptop", notOurs), /wasn't what/);
});

test("joining a team (#286): an invite's token, a name and a password become this computer's device token", async () => {
  const seen: { url: string; body: unknown }[] = [];
  const fake: typeof fetch = async (input, init) => {
    seen.push({ url: String(input), body: JSON.parse(String(init?.body)) });
    return new Response(JSON.stringify({ deviceId: "d9", token: "j".repeat(43), account: {} }), { status: 201 });
  };
  assert.deepEqual(await joinTeam("https://b.example", "TOKEN", "Bo", "pw", "Laptop", fake), {
    deviceId: "d9",
    token: "j".repeat(43),
  });
  assert.deepEqual(seen, [
    {
      url: "https://b.example/api/v1/auth/join",
      body: { token: "TOKEN", name: "Bo", password: "pw", device: { label: "Laptop", platform: "desktop" } },
    },
  ]);
  // The renderer's choice is checked before main acts on it.
  assert.deepEqual(
    checkWhereChoice({ kind: "join", url: "https://b.example", token: "T", name: "Bo", password: "p" }),
    {
      kind: "join",
      url: "https://b.example",
      token: "T",
      name: "Bo",
      password: "p",
    },
  );
  assert.equal(
    checkWhereChoice({ kind: "join", url: "https://b.example", token: "", name: "Bo", password: "p" }),
    undefined,
  );
});

const fakeCrypto = (available: boolean): Encryption => ({
  isEncryptionAvailable: () => available,
  encryptString: (t) => Buffer.from(`enc:${Buffer.from(t).toString("base64")}`),
  decryptString: (d) => Buffer.from(d.toString().slice(4), "base64").toString(),
});

test("device token: kept encrypted, read back, cleared; never stored when there's no OS encryption", () => {
  const dir = mkdtempSync(join(tmpdir(), "smarty-token-"));
  try {
    const file = join(dir, "device-token.bin");
    const store = new DeviceTokenStore(file, fakeCrypto(true));
    store.save("secret-token-value");
    assert.ok(!readFileSync(file, "utf8").includes("secret-token-value"), "not in the clear");
    assert.equal(store.load(), "secret-token-value");
    store.clear();
    assert.equal(store.load(), undefined);
    const none = new DeviceTokenStore(file, fakeCrypto(false));
    assert.equal(none.canKeep(), false);
    assert.throws(() => none.save("x"));
    assert.equal(existsSync(file), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("settings: where bots run is stored, checked, and never set by a renderer's patch", () => {
  assert.deepEqual(parseSettings({}).gateway, { mode: "local" });
  assert.equal(parseSettings({}).keepRunning, false);
  const server = { mode: "server", url: "https://b.example", deviceId: "d1" };
  assert.deepEqual(parseSettings({ gateway: server }).gateway, server);
  assert.deepEqual(parseSettings({ gateway: { mode: "server", url: "file:///x", deviceId: "d" } }).gateway, {
    mode: "local",
  });
  assert.equal(checkSettingsPatch({ gateway: { mode: "local" } }), undefined);
  assert.deepEqual(checkSettingsPatch({ keepRunning: true }), { keepRunning: true });
});

test("where-bots-run choices from the renderer are checked", () => {
  assert.deepEqual(checkWhereChoice({ kind: "local" }), { kind: "local" });
  assert.deepEqual(checkWhereChoice({ kind: "code", url: "https://b", code: "ABCD2345" }), {
    kind: "code",
    url: "https://b",
    code: "ABCD2345",
  });
  assert.equal(checkWhereChoice({ kind: "sign-in", url: "https://b", name: "", password: "x" }), undefined);
  assert.equal(checkWhereChoice({ kind: "other" }), undefined);
  assert.equal(checkWhereChoice(null), undefined);
});
