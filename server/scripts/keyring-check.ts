// CI check for Linux keys (#118): saves, reads and removes a provider key and a bot secret through the store the
// gateway would choose here, and fails unless that store is the one expected (`keychain` or `file`).
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KeychainKeyStore } from "../src/keys.ts";
import { chooseSecretBackend, FileKeyStore, FileSecretStore, probeKeychain, SecretFile } from "../src/secret-file.ts";
import { KeychainSecretStore } from "../src/secrets.ts";

const expected = process.argv[2];
const choice = chooseSecretBackend(process.env, process.platform, probeKeychain);
console.log(`chosen: ${choice.backend} (${choice.why})`);
if (choice.backend !== expected) {
  console.error(`expected ${expected}`);
  process.exit(1);
}
const dir = mkdtempSync(join(tmpdir(), "keyring-check-"));
const file = new SecretFile(join(dir, "secrets"));
// Service names of their own, so a real key is never touched.
const keys = choice.backend === "file" ? new FileKeyStore(file) : new KeychainKeyStore("smarty-prompts-ci-check", []);
const secrets =
  choice.backend === "file" ? new FileSecretStore(file) : new KeychainSecretStore("smarty-prompts-ci-check-secrets");
const key = `ci-key-${Date.now()}`;
const secret = `ci-secret-${Date.now()}`;
try {
  keys.set("openai", key);
  secrets.set("bot/CI_TOKEN", secret);
  if (keys.get("openai") !== key) throw new Error("the key didn't come back");
  if (secrets.get("bot/CI_TOKEN") !== secret) throw new Error("the secret didn't come back");
  if (choice.backend === "file") {
    const onDisk = readFileSync(join(dir, "secrets", "store.json"), "utf8");
    if (onDisk.includes(key) || onDisk.includes(secret)) throw new Error("a value is in plain text");
  }
  keys.delete("openai");
  secrets.delete("bot/CI_TOKEN");
  if (keys.get("openai") !== undefined || secrets.get("bot/CI_TOKEN") !== undefined) throw new Error("not removed");
  console.log("keys and secrets: saved, read and removed");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
