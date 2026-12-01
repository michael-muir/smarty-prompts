// The accounts store (#160): schema versions, one account, hashed tokens, expiry, devices and pairing codes.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { AuthError, AuthStore, COOKIE_SESSION_MS, PAIRING_CODE_MS } from "../src/auth/store.ts";
import { hashToken, normalizePairingCode, PAIRING_ALPHABET } from "../src/auth/tokens.ts";

function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

test("auth store: a new file gets the schema; reopening keeps it; a newer schema is refused", () => {
  const dir = mkdtempSync(join(tmpdir(), "smarty-auth-"));
  try {
    const file = join(dir, "gateway.db");
    const a = new AuthStore(file);
    a.createAccount("Mia", "scrypt$hash");
    a.close();
    const b = new AuthStore(file);
    assert.equal(b.hasAccount(), true);
    b.close();
    const raw = new DatabaseSync(file);
    raw.exec("PRAGMA user_version = 99");
    raw.close();
    assert.throws(() => new AuthStore(file), /newer version/);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("auth store: one account per gateway, names case-folded, bad names refused", () => {
  const s = new AuthStore(":memory:");
  assert.equal(s.hasAccount(), false);
  assert.throws(() => s.createAccount("  ", "h"), AuthError);
  const acc = s.createAccount(" Mia ", "h");
  assert.equal(acc.name, "Mia");
  assert.equal(s.accountByName("MIA")?.id, acc.id);
  assert.throws(
    () => s.createAccount("Other", "h"),
    (e) => e instanceof AuthError && e.status === 409,
  );
});

test("auth store: tokens are kept only as hashes; a cookie session expires; a device session doesn't", () => {
  const c = clock();
  const s = new AuthStore(":memory:", c.now);
  const acc = s.createAccount("Mia", "h");
  const cookie = s.startCookieSession(acc.id);
  const device = s.addDevice(acc.id, "Phone", "android");
  assert.equal(s.sessionFor(cookie.token, "cookie")?.id, cookie.session.id);
  assert.equal(s.sessionFor(cookie.token, "device"), undefined, "a cookie isn't a device token");
  assert.equal(s.sessionFor(device.token, "device")?.deviceId, device.deviceId);
  // What the file holds: hashes only.
  const dump = JSON.stringify(s.devices());
  assert.ok(!dump.includes(device.token));
  c.advance(COOKIE_SESSION_MS + 1);
  assert.equal(s.sessionFor(cookie.token, "cookie"), undefined);
  assert.ok(s.sessionFor(device.token, "device"));
  assert.equal(hashToken(device.token).length, 64);
});

test("auth store: removing a device ends its sessions; a new password ends the others", () => {
  const s = new AuthStore(":memory:");
  const acc = s.createAccount("Mia", "h");
  const keep = s.startCookieSession(acc.id);
  const other = s.startCookieSession(acc.id);
  const phone = s.addDevice(acc.id, "Phone", "ios");
  assert.deepEqual(s.removeDevice(phone.deviceId), [phone.session.id]);
  assert.equal(s.removeDevice(phone.deviceId), undefined);
  assert.equal(s.sessionFor(phone.token, "device"), undefined);
  const ended = s.setPassword(acc.id, "h2", keep.session.id);
  assert.deepEqual(ended, [other.session.id]);
  assert.ok(s.sessionFor(keep.token, "cookie"));
  assert.equal(s.accountByName("mia")?.passwordHash, "h2");
});

test("auth store: a pairing code works once, within ten minutes, typed loosely", () => {
  const c = clock();
  const s = new AuthStore(":memory:", c.now);
  const { code, expiresAt } = s.newPairingCode(undefined, undefined);
  assert.equal(code.length, 8);
  assert.ok([...code].every((ch) => PAIRING_ALPHABET.includes(ch)));
  assert.equal(expiresAt, c.now() + PAIRING_CODE_MS);
  const typed = `${code.slice(0, 4).toLowerCase()}-${code.slice(4)}`;
  assert.equal(normalizePairingCode(typed), code);
  const made = s.redeemPairingCode(typed, "Laptop", "desktop");
  assert.ok(s.sessionFor(made.token, "device"));
  assert.throws(() => s.redeemPairingCode(code, "Again", "desktop"), AuthError);
  const late = s.newPairingCode(undefined, undefined);
  c.advance(PAIRING_CODE_MS);
  assert.throws(() => s.redeemPairingCode(late.code, "Late", "desktop"), AuthError);
  assert.throws(() => s.redeemPairingCode("NOPE2345", "Wrong", "desktop"), AuthError);
  assert.equal(s.devices().length, 1);
});
