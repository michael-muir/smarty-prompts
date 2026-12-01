// Passwords, who a request is, sign-in limits and where the gateway may listen (#160).
import assert from "node:assert/strict";
import { test } from "node:test";
import { type AccessInput, decideAccess } from "../src/auth/access.ts";
import { SignInLimiter } from "../src/auth/limits.ts";
import { hashPassword, passwordProblem, verifyPassword } from "../src/auth/passwords.ts";
import type { Session } from "../src/auth/store.ts";
import { checkBind, httpWarning } from "../src/bind.ts";

test("passwords: scrypt with its parameters in the stored string; wrong ones and junk fail", async () => {
  const stored = await hashPassword("correct horse battery");
  assert.match(stored, /^scrypt\$15\$8\$1\$[\w-]+\$[\w-]+$/);
  assert.notEqual(await hashPassword("correct horse battery"), stored, "a fresh salt each time");
  assert.equal(await verifyPassword("correct horse battery", stored), true);
  assert.equal(await verifyPassword("correct horse batterY", stored), false);
  assert.equal(await verifyPassword("x", "not a hash"), false);
  assert.match(passwordProblem("short") ?? "", /at least 10/);
  assert.equal(passwordProblem("long enough!"), undefined);
});

test("passwords: an aborted hash stops", async () => {
  const ac = new AbortController();
  ac.abort(new Error("stop"));
  await assert.rejects(hashPassword("correct horse battery", ac.signal), /stop/);
});

const session: Session = { id: "s1", accountId: "a1", kind: "cookie", deviceId: undefined };
const base: AccessInput = {
  method: "GET",
  path: "/bots",
  launchTokenSet: false,
  launchTokenMatches: false,
  bearerGiven: false,
  deviceSession: undefined,
  cookieSession: undefined,
  csrfHeader: false,
  fromLoopback: true,
  accountsExist: false,
};

test("access: the launch token, a device token and a cookie each let a request in", () => {
  assert.deepEqual(
    decideAccess({ ...base, launchTokenSet: true, launchTokenMatches: true, bearerGiven: true }).allowed,
    true,
  );
  const device = { ...session, kind: "device" as const, deviceId: "d1" };
  assert.deepEqual(decideAccess({ ...base, bearerGiven: true, deviceSession: device }), {
    allowed: true,
    who: { kind: "session", session: device },
  });
  assert.equal(decideAccess({ ...base, cookieSession: session }).allowed, true);
});

test("access: a cookie change needs the header; a wrong bearer fails even on public routes", () => {
  assert.deepEqual(decideAccess({ ...base, method: "POST", cookieSession: session }), {
    allowed: false,
    status: 403,
    error: "Send the X-SmartyPrompts header with changes",
  });
  assert.equal(decideAccess({ ...base, method: "POST", cookieSession: session, csrfHeader: true }).allowed, true);
  const wrong = decideAccess({ ...base, path: "/health", bearerGiven: true, launchTokenSet: true });
  assert.equal(wrong.allowed, false);
});

test("access: local mode is the open loopback gateway only while there's no token and no account", () => {
  assert.equal(decideAccess(base).allowed, true);
  assert.equal(decideAccess({ ...base, fromLoopback: false }).allowed, false);
  assert.equal(decideAccess({ ...base, launchTokenSet: true }).allowed, false);
  assert.equal(decideAccess({ ...base, accountsExist: true }).allowed, false);
  for (const [method, path] of [
    ["GET", "/health"],
    ["POST", "/auth/sign-in"],
    ["POST", "/auth/setup"],
    ["POST", "/pairing/redeem"],
  ]) {
    const a = decideAccess({
      ...base,
      method: method ?? "",
      path: path ?? "",
      accountsExist: true,
      fromLoopback: false,
    });
    assert.deepEqual(a, { allowed: true, who: { kind: "anonymous" } }, `${method} ${path}`);
  }
  assert.equal(decideAccess({ ...base, method: "POST", path: "/pairing", accountsExist: true }).allowed, false);
});

test("limits: five free tries, then a growing wait up to fifteen minutes; success clears it", () => {
  let t = 0;
  const l = new SignInLimiter(() => t);
  const keys = ["name:mia"];
  for (let i = 0; i < 5; i++) {
    assert.equal(l.waitFor(keys), 0);
    l.failed(keys);
  }
  assert.equal(l.waitFor(keys), 30_000);
  for (let i = 0; i < 10; i++) l.failed(keys);
  assert.equal(l.waitFor(keys), 15 * 60 * 1000);
  t += 15 * 60 * 1000;
  assert.equal(l.waitFor(keys), 0);
  l.succeeded(keys);
  l.failed(keys);
  assert.equal(l.waitFor(keys), 0);
});

test("bind: beyond loopback needs a token or an account, and plain HTTP there is warned about", () => {
  assert.equal(checkBind("127.0.0.1", undefined, false), undefined);
  assert.match(checkBind("0.0.0.0", undefined, false) ?? "", /GATEWAY_TOKEN or make an account/);
  assert.equal(checkBind("0.0.0.0", undefined, true), undefined);
  assert.equal(checkBind("0.0.0.0", "t", false), undefined);
  assert.equal(httpWarning("127.0.0.1", undefined), undefined);
  assert.match(httpWarning("0.0.0.0", undefined) ?? "", /HTTPS/);
  assert.equal(httpWarning("0.0.0.0", "https://bots.example.com"), undefined);
});
