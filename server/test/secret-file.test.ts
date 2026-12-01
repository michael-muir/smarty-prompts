// Keys and secrets without a keychain (#118): the encrypted file keeps values across restarts, never in plain text,
// readable only by the user, and a damaged file is an error rather than an empty store; and which backend is chosen.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { KeyStoreUnavailableError } from "../src/keys.ts";
import { chooseSecretBackend, FileKeyStore, FileSecretStore, SecretFile } from "../src/secret-file.ts";
import { SecretStoreUnavailableError } from "../src/secrets.ts";

const dirs: string[] = [];
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
const fresh = () => {
  const d = mkdtempSync(join(tmpdir(), "secret-file-"));
  dirs.push(d);
  return join(d, "secrets");
};

test("secret file: keys and bot secrets round-trip and survive a restart, never in plain text", () => {
  const dir = fresh();
  const keys = new FileKeyStore(new SecretFile(dir));
  const secrets = new FileSecretStore(new SecretFile(dir));
  keys.set("openai", "sk-plain-key-123456");
  secrets.set("nova/GITHUB_TOKEN", "ghp_secret_value_987");
  assert.equal(keys.get("openai"), "sk-plain-key-123456");

  const again = new SecretFile(dir);
  assert.equal(new FileKeyStore(again).get("openai"), "sk-plain-key-123456");
  assert.equal(new FileSecretStore(again).get("nova/GITHUB_TOKEN"), "ghp_secret_value_987");
  assert.equal(new FileKeyStore(again).get("xai"), undefined);

  const onDisk = readFileSync(join(dir, "store.json"), "utf8");
  assert.ok(!onDisk.includes("sk-plain-key") && !onDisk.includes("ghp_secret"), "no value in plain text");
  assert.ok(!onDisk.includes("GITHUB_TOKEN") && !onDisk.includes("openai"), "nor even the names");

  new FileKeyStore(again).delete("openai");
  new FileKeyStore(again).delete("openai"); // a second delete is fine
  assert.equal(new FileKeyStore(new SecretFile(dir)).get("openai"), undefined);
  assert.equal(new FileSecretStore(new SecretFile(dir)).get("nova/GITHUB_TOKEN"), "ghp_secret_value_987");
});

test("secret file: only the user can read it", { skip: process.platform === "win32" }, () => {
  const dir = fresh();
  new FileKeyStore(new SecretFile(dir)).set("openai", "k-123456");
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.equal(statSync(join(dir, "store.json")).mode & 0o777, 0o600);
  assert.equal(statSync(join(dir, "store.key")).mode & 0o777, 0o600);
});

test("secret file: a damaged file or a lost key is an error, and saving doesn't wipe what's there", () => {
  const dir = fresh();
  new FileKeyStore(new SecretFile(dir)).set("openai", "k-123456");
  const store = readFileSync(join(dir, "store.json"), "utf8");

  writeFileSync(join(dir, "store.key"), Buffer.alloc(32, 1).toString("base64"));
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.equal(new FileKeyStore(new SecretFile(dir)).get("openai"), undefined, "a read falls back to the env");
    assert.throws(() => new FileKeyStore(new SecretFile(dir)).set("xai", "x-123456"), KeyStoreUnavailableError);
    assert.throws(() => new FileSecretStore(new SecretFile(dir)).set("a/B", "v-123456"), SecretStoreUnavailableError);
    assert.equal(readFileSync(join(dir, "store.json"), "utf8"), store, "the saved keys are left as they were");

    rmSync(join(dir, "store.key"));
    assert.throws(() => new SecretFile(dir).get("keys", "openai"), /key file is missing/);
    assert.throws(() => new FileKeyStore(new SecretFile(dir)).set("xai", "x-123456"), KeyStoreUnavailableError);
    assert.equal(readFileSync(join(dir, "store.json"), "utf8"), store, "a lost key never means a new, empty store");

    writeFileSync(join(dir, "store.json"), "{not json");
    assert.throws(() => new SecretFile(dir).get("keys", "openai"), /can't be read/);
  } finally {
    console.warn = warn;
  }
});

test("secret store choice: SECRET_STORE decides; otherwise the keychain, or the file on Linux without one", () => {
  const ok = () => {};
  const none = () => {
    throw new Error("no D-Bus session");
  };
  assert.equal(chooseSecretBackend({ SECRET_STORE: "file" }, "win32", ok).backend, "file");
  assert.equal(chooseSecretBackend({ SECRET_STORE: "Keychain" }, "linux", none).backend, "keychain");
  assert.equal(chooseSecretBackend({}, "linux", ok).backend, "keychain");
  const fallback = chooseSecretBackend({}, "linux", none);
  assert.deepEqual(fallback, { backend: "file", why: "no Secret Service (no D-Bus session)" });
  assert.equal(chooseSecretBackend({}, "darwin", none).backend, "keychain", "only Linux falls back");
  assert.equal(chooseSecretBackend({}, "win32", none).backend, "keychain");
  assert.match(chooseSecretBackend({ SECRET_STORE: "files" }, "linux", ok).why, /isn't keychain or file/);
});

test("secret store choice: Linux remembers the first choice, so a later start without the keyring doesn't switch", () => {
  let kept: string | undefined;
  const memory = { get: () => kept, set: (b: string) => (kept = b) };
  const ok = () => {};
  const none = () => {
    throw new Error("no D-Bus session");
  };
  assert.equal(chooseSecretBackend({}, "linux", ok, memory).backend, "keychain");
  assert.equal(kept, "keychain");
  const later = chooseSecretBackend({}, "linux", none, memory);
  assert.equal(later.backend, "keychain", "over SSH the keys are still looked for where they were saved");
  assert.match(later.why, /first start/);
  assert.equal(chooseSecretBackend({ SECRET_STORE: "file" }, "linux", ok, memory).backend, "file");

  kept = undefined;
  assert.equal(chooseSecretBackend({}, "linux", none, memory).backend, "file");
  assert.equal(chooseSecretBackend({}, "linux", ok, memory).backend, "file", "a keyring that turns up later too");
});

test("secret file: two processes saving their first key share one key file", () => {
  const dir = fresh();
  const a = new SecretFile(dir);
  const b = new SecretFile(dir);
  a.set("keys", "openai", "k-aaaaaa");
  b.set("keys", "xai", "x-bbbbbb"); // b hasn't read the key yet: it must use a's, not fail or replace it
  assert.equal(new SecretFile(dir).get("keys", "xai"), "x-bbbbbb");
});

test("secret file: a failed save changes nothing, in memory or on disk", () => {
  const dir = fresh();
  const file = new SecretFile(dir);
  file.set("keys", "openai", "k-123456");
  // A folder where the file goes: the save can't land.
  rmSync(join(dir, "store.json"));
  mkdirSync(join(dir, "store.json", "in-the-way"), { recursive: true });
  assert.throws(() => file.set("keys", "openai", "k-changed"));
  assert.throws(() => file.delete("keys", "openai"));
  assert.equal(file.get("keys", "openai"), "k-123456");
  assert.deepEqual(readdirSync(dir).sort(), ["store.json", "store.key"], "no temp file left behind");
});
