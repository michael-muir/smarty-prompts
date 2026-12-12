// Email bridge safety (#386): address and @domain allow lists, the SPF/DKIM/DMARC drop, auto-replies, our own mail,
// the per-thread loop guard, and the ignored-senders log in the bridge's status. Against a fake mailbox; offline.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { onAllowList } from "../src/bridges/allow.ts";
import { autoReply, type EmailOptions, emailFactory, failedAuth, MAX_PER_THREAD_HOUR } from "../src/bridges/email.ts";
import { BridgeManager, MAX_IGNORED } from "../src/bridges/manager.ts";
import { BridgeStore } from "../src/bridges/store.ts";
import { MailboxStore } from "../src/mail/store.ts";
import { MemorySecretStore } from "../src/secrets.ts";
import type { Bridge, BridgeEvent, IgnoredMail } from "../src/types.ts";
import { FakeMailbox } from "./fakes/mailbox.ts";

const T0 = Date.parse("2026-12-12T10:00:00Z");
const TO = "me+research@example.com";

async function waitFor(check: () => boolean, what: string, ms = 3000): Promise<void> {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

const quickSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new Error("aborted"));
    const t = setTimeout(resolve, Math.min(ms, 5));
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(new Error("aborted"));
      },
      { once: true },
    );
  });

function options(fake: FakeMailbox): EmailOptions {
  const store = new MailboxStore(":memory:", new MemorySecretStore());
  store.insert(
    {
      id: "mb1",
      ownerId: "owner",
      kind: "imap",
      address: "me@example.com",
      secretRef: "mailbox:mb1",
      host: "imap.example.com",
      smtpHost: "smtp.example.com",
      createdAt: 0,
    },
    "app-password",
  );
  return {
    mail: { store, tokens: async () => "t", hasConnector: () => false },
    ownerKey: (ownerId) => ownerId ?? "owner",
    source: () => fake,
    now: () => T0,
    pollMs: 5,
    sleep: quickSleep,
  };
}

const bridge = (allow: string[]): Bridge => ({
  id: "b1",
  ownerId: null,
  visibility: "private",
  kind: "email",
  name: "Email",
  secretRefs: [],
  allow,
  links: [],
  config: { mailboxId: "mb1", alias: "research" },
  createdAt: 0,
});

test("allow lists take addresses and @domains, without case; other apps match exactly", () => {
  const email = { kind: "email" as const, allow: ["Ann@Example.org", "@team.dev"] };
  assert.ok(onAllowList(email, "ann@example.org"));
  assert.ok(onAllowList(email, "bo@TEAM.dev"));
  assert.ok(!onAllowList(email, "bo@evil-team.dev"));
  assert.ok(!onAllowList(email, "bo@sub.team.dev"));
  assert.ok(!onAllowList({ kind: "matrix", allow: ["@team.dev"] }, "x@team.dev"));
});

test("authentication failures and auto-replies are recognised", () => {
  assert.ok(failedAuth({ "authentication-results": "mx.example.com; spf=pass; dkim=fail header.d=x; dmarc=pass" }));
  assert.ok(failedAuth({ "authentication-results": "mx; DMARC=FAIL (p=reject)" }));
  assert.ok(!failedAuth({ "authentication-results": "mx; spf=softfail; dkim=none; dmarc=pass" }));
  assert.ok(!failedAuth(undefined));
  assert.ok(autoReply({ "auto-submitted": "auto-replied" }));
  assert.ok(!autoReply({ "auto-submitted": "no" }));
  assert.ok(autoReply({ precedence: "bulk" }));
  assert.ok(autoReply({ "list-id": "<news.example.com>" }));
  assert.ok(!autoReply({}));
});

test("strangers, forged mail, auto-replies, our own mail and floods are ignored; a stranger's mail isn't read", async () => {
  const fake = new FakeMailbox();
  const ignored: IgnoredMail[] = [];
  const allow = ["ann@example.org", "@team.dev"];
  const host = {
    state: { get: () => undefined, set: () => {} },
    publicUrl: undefined,
    bridge: () => bridge(allow),
    ignored: (m: IgnoredMail) => {
      ignored.push(m);
    },
  };
  const stranger = fake.add({ from: "eve@evil.example", to: TO, subject: "Hi", messageId: "<e@x>", text: "x" }, T0 + 1);
  fake.add(
    {
      from: "ann@example.org",
      to: TO,
      messageId: "<f@x>",
      text: "forged",
      headers: { "Authentication-Results": "mx.example.com; spf=fail smtp.mailfrom=example.org" },
    },
    T0 + 2,
  );
  fake.add(
    { from: "bo@team.dev", to: TO, messageId: "<o@x>", text: "away", headers: { "Auto-Submitted": "auto-replied" } },
    T0 + 3,
  );
  fake.add({ from: TO, to: TO, messageId: "<self@x>", text: "our own" }, T0 + 4);
  for (let i = 0; i < MAX_PER_THREAD_HOUR + 2; i++) {
    fake.add(
      {
        from: "bo@team.dev",
        to: TO,
        messageId: `<r${i}@x>`,
        inReplyTo: "<root@x>",
        references: "<root@x>",
        text: `n${i}`,
      },
      T0 + 10 + i,
    );
  }
  // Made with an empty allow list: the saved one, which allows people, is read as each email comes.
  const a = emailFactory(options(fake)).create(bridge([]), {}, host);
  const ctl = new AbortController();
  const events: BridgeEvent[] = [];
  const done = a.connect(ctl.signal, (e) => events.push(e));
  try {
    await waitFor(() => ignored.length >= 5, "the ignored log");
    const msgs = events.filter((e) => e.kind === "message");
    assert.equal(msgs.length, MAX_PER_THREAD_HOUR);
    assert.ok(msgs.every((m) => m.userId === "bo@team.dev" && m.chatId === "<root@x>"));
    assert.deepEqual(
      ignored.map((i) => [i.from, i.reason]),
      [
        ["eve@evil.example", "not-allowed"],
        ["ann@example.org", "failed-auth"],
        ["bo@team.dev", "auto-reply"],
        ["bo@team.dev", "too-many"],
        ["bo@team.dev", "too-many"],
      ],
    );
    assert.equal(ignored[0]?.subject, "Hi");
    assert.ok(!fake.fetched.includes(stranger), "a stranger's mail is never read");
  } finally {
    ctl.abort();
    await done;
  }
});

test("the bridge status lists at most 50 ignored emails, newest first", async () => {
  const dir = mkdtempSync(join(tmpdir(), "email-ignored-"));
  const fake = new FakeMailbox();
  const manager = new BridgeManager({
    store: new BridgeStore(dir, new MemorySecretStore()),
    factories: [emailFactory(options(fake))],
    sink: { visibleBots: () => [], message: async () => {} },
  });
  try {
    for (let i = 0; i < MAX_IGNORED + 5; i++) {
      fake.add({ from: `s${i}@evil.example`, to: TO, messageId: `<s${i}@x>`, text: "x" }, T0 + i);
    }
    const b = await manager.add(
      {
        kind: "email",
        name: "Email",
        secrets: {},
        config: { mailboxId: "mb1", alias: "research" },
        allow: ["ann@example.org"],
      },
      null,
      new AbortController().signal,
    );
    await waitFor(() => (manager.status(b.id).ignored?.length ?? 0) >= MAX_IGNORED, "the log");
    const log = manager.status(b.id).ignored ?? [];
    assert.equal(log.length, MAX_IGNORED);
    assert.equal(log[0]?.from, `s${MAX_IGNORED + 4}@evil.example`);
    assert.equal(log[0]?.reason, "not-allowed");
  } finally {
    await manager.stopAll();
    rmSync(dir, { recursive: true, force: true });
  }
});
