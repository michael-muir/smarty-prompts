// The gateway's account commands (#160, #288): create-account makes the first account once; reset-password changes it.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { verifyPassword } from "../src/auth/passwords.ts";
import { createFirstAccount, resetPassword } from "../src/auth/reset.ts";
import { AuthStore } from "../src/auth/store.ts";

test("create-account: makes the first account, refuses a weak password and a second account", async () => {
  const dir = mkdtempSync(join(tmpdir(), "smarty-auth-cli-"));
  const store = new AuthStore(join(dir, "gateway.db"));
  try {
    await assert.rejects(createFirstAccount(store, "admin", "short"));
    assert.equal(store.hasAccount(), false);
    assert.match(await createFirstAccount(store, "admin", "correct horse battery"), /Account admin made/);
    const account = store.accountByName("admin");
    assert.ok(account);
    assert.equal(await verifyPassword("correct horse battery", account.passwordHash), true);
    await assert.rejects(createFirstAccount(store, "other", "correct horse battery"), /already has its account/);
    assert.match(await resetPassword(store, "admin", "another good passphrase"), /New password set/);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
