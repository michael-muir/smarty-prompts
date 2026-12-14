// Email bridge replies (#385): the reply message's headers and parts, SMTP with TLS required, Gmail's send in the
// thread, Graph's reply, the send scope check (FR-MAIL-6), SMTP settings on IMAP mailboxes, and the adapter replying in
// the thread with its files. Fakes only: no mail server, no network.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { simpleParser } from "mailparser";
import { BridgeAuthError } from "../src/bridges/adapter.ts";
import { EMAIL_LIMITS, type EmailOptions, emailFactory } from "../src/bridges/email.ts";
import { fitButtons } from "../src/bridges/manager.ts";
import { cantSend, type MailDeps, mailboxView, RECONNECT_TO_SEND } from "../src/mail/mailboxes.ts";
import { mailRoute } from "../src/mail/routes.ts";
import {
  buildMessage,
  type MailReply,
  replySubject,
  type Sent,
  type SmtpOptions,
  sendReply,
  simpleHtml,
} from "../src/mail/send.ts";
import { MailError } from "../src/mail/source.ts";
import { MailboxStore } from "../src/mail/store.ts";
import { MemorySecretStore } from "../src/secrets.ts";
import type { Bridge, BridgeEvent, Mailbox } from "../src/types.ts";
import { FakeMailbox } from "./fakes/mailbox.ts";

const T0 = Date.parse("2026-12-12T10:00:00Z");
const GMAIL_SEND = "https://www.googleapis.com/auth/gmail.send";

const reply: MailReply = {
  from: "me+research@example.com",
  to: "ann@example.org",
  subject: "Plan",
  inReplyTo: "<b@x>",
  references: ["<a@x>", "<b@x>"],
  sourceId: "src-2",
  threadId: "thread-9",
  text: "**Done.** See the file.",
  html: simpleHtml("**Done.** See the file."),
  files: [{ name: "plan.txt", content: new TextEncoder().encode("the plan") }],
};

const imap: Mailbox = {
  id: "mb1",
  ownerId: "owner",
  kind: "imap",
  address: "me@example.com",
  secretRef: "mailbox:mb1",
  host: "imap.example.com",
  smtpHost: "smtp.example.com",
  createdAt: 0,
};
const gmail: Mailbox = {
  id: "mb2",
  ownerId: "owner",
  kind: "gmail",
  address: "me@gmail.com",
  secretRef: "connector:g1",
  createdAt: 0,
};
const outlook: Mailbox = {
  id: "mb3",
  ownerId: "owner",
  kind: "outlook",
  address: "me@outlook.com",
  secretRef: "connector:o1",
  createdAt: 0,
};

function deps(over: Partial<MailDeps> = {}): MailDeps {
  const store = new MailboxStore(":memory:", new MemorySecretStore());
  store.insert(imap, "app-password");
  return { store, tokens: async () => "tok", hasConnector: () => true, ...over };
}

/** A fetch that records requests and answers `status`. */
function recorder(status = 202) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(status === 202 ? null : "{}", { status });
  }) as typeof globalThis.fetch;
  return { calls, fetch };
}

test("replies say Re: once and carry a simple, escaped HTML part", () => {
  assert.equal(replySubject("Plan"), "Re: Plan");
  assert.equal(replySubject("RE: Plan"), "RE: Plan");
  assert.equal(replySubject(""), "Re: (no subject)");
  const html = simpleHtml("**hi** <script>x</script> [docs](https://a.dev)\nline\n\n`code`");
  assert.match(html, /<b>hi<\/b> &lt;script&gt;x&lt;\/script&gt; <a href="https:\/\/a.dev">docs<\/a><br>/);
  assert.match(html, /<p><code>code<\/code><\/p>/);
});

test("the reply is threaded: In-Reply-To, References, subject, both parts and the file", async () => {
  const raw = await buildMessage(reply, "<r1@example.com>");
  const parsed = await simpleParser(raw);
  assert.equal(parsed.messageId, "<r1@example.com>");
  assert.equal(parsed.inReplyTo, "<b@x>");
  assert.deepEqual(parsed.references, ["<a@x>", "<b@x>"]);
  assert.equal(parsed.subject, "Re: Plan");
  assert.equal(parsed.from?.value[0]?.address, "me+research@example.com");
  assert.match(parsed.text ?? "", /\*\*Done\.\*\*/);
  assert.match(String(parsed.html), /<b>Done\.<\/b>/);
  assert.equal(parsed.attachments[0]?.filename, "plan.txt");
});

test("SMTP: TLS is required on every port, with the mailbox's own sign-in", async () => {
  const d = deps();
  const seen: { opts: SmtpOptions; envelope: { from: string; to: string[] }; raw: Buffer }[] = [];
  const smtp = async (opts: SmtpOptions, raw: Buffer, envelope: { from: string; to: string[] }) => {
    seen.push({ opts, envelope, raw });
  };
  const sent = await sendReply({ ...d, smtp }, imap, reply, new AbortController().signal);
  assert.match(sent.messageId, /^<[0-9a-f-]+@example\.com>$/);
  assert.equal(seen[0]?.opts.port, 465);
  assert.equal(seen[0]?.opts.secure, true);
  assert.equal(seen[0]?.opts.requireTLS, true);
  assert.deepEqual(seen[0]?.opts.auth, { user: "me@example.com", pass: "app-password" });
  assert.deepEqual(seen[0]?.envelope, { from: "me@example.com", to: ["ann@example.org"] });
  assert.match(seen[0]?.raw.toString() ?? "", /In-Reply-To: <b@x>/);
  await sendReply({ ...d, smtp }, { ...imap, smtpPort: 587 }, reply, new AbortController().signal);
  assert.equal(seen[1]?.opts.secure, false, "STARTTLS on 587…");
  assert.equal(seen[1]?.opts.requireTLS, true, "…and required");
  const { smtpHost: _h, ...noSmtp } = imap;
  await assert.rejects(
    sendReply({ ...d, smtp }, noSmtp, reply, new AbortController().signal),
    (e) => e instanceof MailError && e.reason === "signin",
  );
});

test("Gmail sends the raw reply in its thread; a refused token says to reconnect", async () => {
  const r = recorder(200);
  await sendReply(
    deps({ fetch: r.fetch, gmailBase: "https://gmail.test" }),
    gmail,
    reply,
    new AbortController().signal,
  );
  const call = r.calls[0];
  assert.equal(call?.url, "https://gmail.test/gmail/v1/users/me/messages/send");
  assert.equal(call?.init.method, "POST");
  const body = JSON.parse(String(call?.init.body)) as { raw: string; threadId: string };
  assert.equal(body.threadId, "thread-9");
  assert.match(Buffer.from(body.raw, "base64url").toString(), /References: <a@x> <b@x>/);
  const refused = recorder(403);
  await assert.rejects(
    sendReply(deps({ fetch: refused.fetch }), gmail, reply, new AbortController().signal),
    (e) => e instanceof MailError && e.reason === "signin" && /Reconnect/.test(e.message),
  );
});

test("Outlook replies to the message through Graph, with the HTML and the file", async () => {
  const r = recorder(202);
  await sendReply(
    deps({ fetch: r.fetch, graphBase: "https://graph.test" }),
    outlook,
    reply,
    new AbortController().signal,
  );
  const call = r.calls[0];
  assert.equal(call?.url, "https://graph.test/v1.0/me/messages/src-2/reply");
  const body = JSON.parse(String(call?.init.body)) as {
    message: { body: { contentType: string; content: string }; attachments: { name: string }[] };
  };
  assert.equal(body.message.body.contentType, "HTML");
  assert.match(body.message.body.content, /<b>Done\.<\/b>/);
  assert.equal(body.message.attachments[0]?.name, "plan.txt");
});

test("connections without the send scope can't send until reconnected; the list says so", () => {
  const scopes: Record<string, string[] | undefined> = { g1: ["https://www.googleapis.com/auth/gmail.readonly"] };
  const d = deps({ grantedScopes: (id) => scopes[id] });
  assert.equal(cantSend(d, gmail), RECONNECT_TO_SEND);
  assert.equal(mailboxView(d, gmail).canSend, false);
  scopes.g1 = ["https://www.googleapis.com/auth/gmail.readonly", GMAIL_SEND];
  assert.equal(cantSend(d, gmail), undefined);
  scopes.o1 = ["Mail.Read"];
  assert.equal(cantSend(d, outlook), RECONNECT_TO_SEND);
  scopes.o1 = ["Mail.ReadWrite", "Mail.Send"];
  assert.equal(cantSend(d, outlook), undefined);
  assert.equal(cantSend(d, imap), undefined);
  assert.match(cantSend(d, { ...imap, smtpHost: undefined }) ?? "", /SMTP server/);
  assert.equal(mailboxView(d, imap).canSend, true);
});

test("an email bridge on a mailbox that can't send won't start (FR-MAIL-6)", async () => {
  const store = new MailboxStore(":memory:", new MemorySecretStore());
  store.insert(gmail);
  const o: EmailOptions = {
    mail: { store, tokens: async () => "t", hasConnector: () => true, grantedScopes: () => ["gmail.readonly"] },
    ownerKey: () => "owner",
    source: () => new FakeMailbox(),
  };
  const f = emailFactory(o);
  await assert.rejects(f.check({}, new AbortController().signal, { mailboxId: "mb2" }, null), (e) => {
    return e instanceof BridgeAuthError && e.message === RECONNECT_TO_SEND;
  });
  const b: Bridge = {
    id: "b1",
    ownerId: null,
    visibility: "private",
    kind: "email",
    name: "Email",
    secretRefs: [],
    allow: [],
    links: [],
    config: { mailboxId: "mb2" },
    createdAt: 0,
  };
  await assert.rejects(
    f.create(b, {}).connect(new AbortController().signal, () => {}),
    BridgeAuthError,
  );
});

test("IMAP mailboxes take an SMTP server when added or later; older tables gain the columns", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mail-smtp-"));
  try {
    const file = join(dir, "gateway.db");
    const old = new DatabaseSync(file);
    old.exec(
      "CREATE TABLE mailboxes (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, kind TEXT NOT NULL, address TEXT NOT NULL, secret_ref TEXT NOT NULL, host TEXT, port INTEGER, username TEXT, created_at INTEGER NOT NULL, checked_at INTEGER)",
    );
    old.exec(
      "INSERT INTO mailboxes VALUES ('mb1', 'owner', 'imap', 'me@example.com', 'mailbox:mb1', 'imap.example.com', NULL, NULL, 0, NULL)",
    );
    old.close();
    const store = new MailboxStore(file, new MemorySecretStore());
    try {
      assert.equal(store.byId("mb1")?.smtpHost, undefined);
      const d: MailDeps = { store, tokens: async () => "t", hasConnector: () => false };
      const signal = new AbortController().signal;
      const patched = await mailRoute(
        d,
        "owner",
        "PATCH",
        ["mb1"],
        { smtpHost: "SMTP.example.com", smtpPort: 587 },
        signal,
      );
      assert.equal(patched.status, 200);
      assert.deepEqual(
        [store.byId("mb1")?.smtpHost, store.byId("mb1")?.smtpPort, (patched.body as { canSend: boolean }).canSend],
        ["smtp.example.com", 587, true],
      );
      const bad = await mailRoute(d, "owner", "PATCH", ["mb1"], { smtpHost: "not a host" }, signal);
      assert.equal(bad.status, 400);
      const cleared = await mailRoute(d, "owner", "PATCH", ["mb1"], { smtpHost: "" }, signal);
      assert.equal((cleared.body as { canSend: boolean }).canSend, false);
      assert.equal((await mailRoute(d, "other", "PATCH", ["mb1"], { smtpHost: "x.dev" }, signal)).status, 404);
    } finally {
      store.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the bridge replies in the thread with its files; replies to its reply stay in the chat; buttons are left off", async () => {
  const dir = mkdtempSync(join(tmpdir(), "email-send-"));
  const fake = new FakeMailbox();
  const store = new MailboxStore(":memory:", new MemorySecretStore());
  store.insert(imap, "app-password");
  const sent: MailReply[] = [];
  let n = 0;
  const o: EmailOptions = {
    mail: { store, tokens: async () => "t", hasConnector: () => false },
    ownerKey: () => "owner",
    source: () => fake,
    now: () => T0,
    pollMs: 5,
    sleep: (ms, signal) =>
      new Promise((resolve, reject) => {
        const t = setTimeout(resolve, Math.min(ms, 5));
        signal.addEventListener(
          "abort",
          () => {
            clearTimeout(t);
            reject(new Error("aborted"));
          },
          { once: true },
        );
      }),
    send: async (_m, r): Promise<Sent> => {
      sent.push(r);
      n += 1;
      return { messageId: `<sent${n}@example.com>` };
    },
  };
  const b: Bridge = {
    id: "b1",
    ownerId: null,
    visibility: "private",
    kind: "email",
    name: "Email",
    secretRefs: [],
    allow: ["ann@example.org"],
    links: [],
    config: { mailboxId: "mb1", alias: "research" },
    createdAt: 0,
  };
  const to = "me+research@example.com";
  fake.add({ from: "ann@example.org", to, subject: "Plan", messageId: "<a@x>", text: "Write it" }, T0 + 1);
  const a = emailFactory(o).create(b, {});
  const ctl = new AbortController();
  const events: BridgeEvent[] = [];
  const done = a.connect(ctl.signal, (e) => events.push(e));
  const until = Date.now() + 3000;
  const wait = async (check: () => boolean) => {
    while (!check()) {
      if (Date.now() > until) throw new Error("timed out");
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  try {
    await wait(() => events.some((e) => e.kind === "message"));
    const file = join(dir, "plan.txt");
    writeFileSync(file, "the plan");
    const ref = await a.send("<a@x>", { text: "Done", files: [{ name: "plan.txt", path: file }] }, ctl.signal);
    assert.deepEqual(ref, { chatId: "<a@x>", id: "<sent1@example.com>" });
    assert.equal(sent[0]?.from, to);
    assert.equal(sent[0]?.to, "ann@example.org");
    assert.equal(sent[0]?.subject, "Plan");
    assert.equal(sent[0]?.inReplyTo, "<a@x>");
    assert.deepEqual(sent[0]?.references, ["<a@x>"]);
    assert.equal(Buffer.from(sent[0]?.files?.[0]?.content ?? []).toString(), "the plan");
    // Ann answers our reply without References: it still lands in the same chat.
    fake.add(
      {
        from: "ann@example.org",
        to,
        subject: "Re: Plan",
        messageId: "<c@x>",
        inReplyTo: "<sent1@example.com>",
        text: "approve 1",
      },
      T0 + 2,
    );
    await wait(() => events.filter((e) => e.kind === "message").length >= 2);
    const second = events.filter((e) => e.kind === "message")[1];
    assert.ok(second?.kind === "message" && second.chatId === "<a@x>" && second.text === "approve 1");
    await a.send("<a@x>", { text: "Approved." }, ctl.signal);
    assert.equal(sent[1]?.inReplyTo, "<c@x>");
    // Approval cards go as a numbered list: email takes no buttons.
    const card = {
      text: "1. Run a command — reply approve 1 or deny 1",
      buttons: [{ label: "Approve", payload: "ap_x" }],
    };
    assert.equal(fitButtons(card, EMAIL_LIMITS).buttons, undefined);
    assert.equal(EMAIL_LIMITS.canEdit, false);
  } finally {
    ctl.abort();
    await done;
    rmSync(dir, { recursive: true, force: true });
  }
});
