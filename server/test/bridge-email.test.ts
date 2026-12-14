// Email bridge (#384): the bot's address, the owner check, the recipient filter, threads keyed by their root
// Message-ID, text and attachment extraction, dedupe and the saved cursor, and each email thread linked to its own
// thread of the bot's chat. Against a fake mailbox; offline.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BridgeAuthError, BridgeError } from "../src/bridges/adapter.ts";
import { botAddress, chatOf, cleanAlias, EMAIL_LIMITS, type EmailOptions, emailFactory } from "../src/bridges/email.ts";
import { ANY_CHAT, route } from "../src/bridges/links.ts";
import type { Delivery, Replier } from "../src/bridges/manager.ts";
import { gatewaySink } from "../src/bridges/sink.ts";
import type { MailDeps } from "../src/mail/mailboxes.ts";
import { MailError } from "../src/mail/source.ts";
import { MailboxStore } from "../src/mail/store.ts";
import { htmlToText, messageText, newPart } from "../src/mail/text.ts";
import { MemorySecretStore } from "../src/secrets.ts";
import type { Bridge, BridgeEvent, Mailbox } from "../src/types.ts";
import { FakeMailbox } from "./fakes/mailbox.ts";

const T0 = Date.parse("2026-12-12T10:00:00Z");

async function waitFor(check: () => boolean, what: string, ms = 3000): Promise<void> {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** A short poll that stops on abort. */
const quickSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new Error("aborted"));
    const t = setTimeout(resolve, Math.min(ms, 5));
    signal.addEventListener("abort", () => (clearTimeout(t), reject(new Error("aborted"))), { once: true });
  });

function setup(fake = new FakeMailbox()) {
  const store = new MailboxStore(":memory:", new MemorySecretStore());
  const mailbox: Mailbox = {
    id: "mb1",
    ownerId: "owner",
    kind: "imap",
    address: "Me@Example.com",
    secretRef: "mailbox:mb1",
    host: "imap.example.com",
    smtpHost: "smtp.example.com",
    createdAt: 0,
  };
  store.insert(mailbox, "app-password");
  const mail: MailDeps = { store, tokens: async () => "t", hasConnector: () => false };
  const opts: EmailOptions = {
    mail,
    ownerKey: (ownerId) => ownerId ?? "owner",
    source: () => fake,
    now: () => T0,
    pollMs: 5,
    sleep: quickSleep,
  };
  return { store, fake, opts, factory: emailFactory(opts) };
}

function bridge(config: Record<string, string> = { mailboxId: "mb1", alias: "research" }): Bridge {
  return {
    id: "b1",
    ownerId: null,
    visibility: "private",
    kind: "email",
    name: "Email",
    secretRefs: [],
    allow: ["ann@example.org"],
    links: [],
    config,
    createdAt: 0,
  };
}

/** A host whose state lives in a variable, as the bridge store keeps it. */
function memoryHost() {
  let saved: unknown;
  return {
    host: {
      state: { get: () => saved, set: (v: unknown) => (saved = JSON.parse(JSON.stringify(v))) },
      publicUrl: undefined,
    },
    saved: () => saved,
  };
}

test("the bot's address is the mailbox's with the alias; aliases are checked", () => {
  assert.equal(botAddress("Me@Example.com", "research"), "me+research@example.com");
  assert.equal(botAddress("me@example.com"), "me@example.com");
  assert.equal(cleanAlias("+Research"), "research");
  assert.equal(cleanAlias("  "), undefined);
  assert.throws(() => cleanAlias("no spaces"), BridgeError);
  assert.equal(EMAIL_LIMITS.canEdit, false);
  assert.equal(EMAIL_LIMITS.buttons, 0);
});

test("check: only the owner's own mailbox, which must sign in; the account is the bot's address", async () => {
  const { factory, fake } = setup();
  const signal = new AbortController().signal;
  assert.deepEqual(await factory.check({}, signal, { mailboxId: "mb1", alias: "research" }, null), {
    account: "me+research@example.com",
  });
  await assert.rejects(factory.check({}, signal, { mailboxId: "mb1" }, "someone-else"), BridgeAuthError);
  await assert.rejects(factory.check({}, signal, { mailboxId: "nope" }, null), BridgeAuthError);
  fake.refuse = new MailError("signin");
  await assert.rejects(factory.check({}, signal, { mailboxId: "mb1" }, null), BridgeAuthError);
  fake.refuse = new MailError("unreachable");
  await assert.rejects(
    factory.check({}, signal, { mailboxId: "mb1" }, null),
    (e) => e instanceof BridgeError && !(e instanceof BridgeAuthError),
  );
});

test("quoted history, signatures and HTML are reduced to the new part", () => {
  assert.equal(
    newPart("Sounds good.\n\nOn Fri, 11 Dec 2026, Bot <me@example.com> wrote:\n> old text\n> more"),
    "Sounds good.",
  );
  assert.equal(newPart("Yes\nOn Fri, 11 Dec 2026 at 10:00, Bot <me@example.com>\nwrote:\n> old"), "Yes");
  assert.equal(newPart("Thanks!\n\nFrom: Bot <me@example.com>\nSent: Friday\nTo: Ann\n\nold"), "Thanks!");
  assert.equal(newPart("Hi\n-- \nAnn\nCEO"), "Hi");
  assert.equal(newPart("a\n> quoted\nb\n-----Original Message-----\nold"), "a\nb");
  assert.equal(
    htmlToText("<p>Hello&nbsp;<b>there</b> &amp; you</p><div>Line<br>two</div><blockquote>old</blockquote>"),
    "Hello there & you\nLine\ntwo",
  );
  assert.equal(htmlToText('<div>New</div><div class="gmail_quote">On … wrote: old</div>'), "New");
  assert.equal(messageText({ text: "", html: "<p>From HTML</p>" }), "From HTML");
});

test("a thread's chat is its root Message-ID, or the thread of a reply the bridge sent", () => {
  assert.equal(chatOf({ messageId: "<a@x>" }), "<a@x>");
  assert.equal(chatOf({ messageId: "<c@x>", inReplyTo: "<b@x>", references: ["<a@x>", "<b@x>"] }), "<a@x>");
  assert.equal(chatOf({ messageId: "<c@x>", inReplyTo: "<b@x>" }), "<b@x>");
  assert.equal(chatOf({ messageId: "<c@x>", inReplyTo: "<ours@x>" }, { "<ours@x>": "<a@x>" }), "<a@x>");
});

test("mail to the bot's address becomes messages per thread; other mail is left alone; nothing comes twice", async () => {
  const { factory, fake } = setup();
  const { host, saved } = memoryHost();
  fake.add(
    { from: "Ann <ann@example.org>", to: "me+research@example.com", messageId: "<old@x>", text: "too old" },
    T0 - 60_000,
  );
  fake.add(
    {
      from: "Ann <ann@example.org>",
      to: "me+research@example.com",
      subject: "Plan",
      messageId: "<a@x>",
      text: "Write the plan.\n-- \nAnn",
      attachment: { name: "notes.txt", content: "hello" },
    },
    T0 + 1000,
  );
  fake.add(
    { from: "bob@example.org", to: "me@example.com", messageId: "<other@x>", text: "not for the bot" },
    T0 + 2000,
  );
  fake.add(
    {
      from: "ann@example.org",
      to: "Me+Research@example.com",
      subject: "Re: Plan",
      messageId: "<b@x>",
      inReplyTo: "<a@x>",
      references: "<a@x>",
      text: "approve 1\n\nOn Sat, Bot wrote:\n> the plan",
    },
    T0 + 3000,
  );
  const a = factory.create(bridge(), {}, host);
  const ctl = new AbortController();
  const events: BridgeEvent[] = [];
  const done = a.connect(ctl.signal, (e) => events.push(e));
  try {
    await waitFor(() => events.filter((e) => e.kind === "message").length >= 2, "two messages");
    const msgs = events.filter((e) => e.kind === "message");
    assert.equal(events[0]?.kind, "ready");
    assert.deepEqual(
      msgs.map((m) => [m.id, m.chatId, m.userId, m.text]),
      [
        ["<a@x>", "<a@x>", "ann@example.org", "Plan\n\nWrite the plan."],
        ["<b@x>", "<a@x>", "ann@example.org", "approve 1"],
      ],
    );
    const first = msgs[0];
    assert.equal(first?.userName, "Ann");
    assert.equal(first?.chatName, "Plan");
    const file = first?.files?.[0];
    assert.ok(file);
    assert.equal(file.name, "notes.txt");
    assert.equal(Buffer.from(await (a.download?.(file, ctl.signal) ?? Promise.reject())).toString(), "hello");
    // The mail for the mailbox's own address was never even read.
    assert.ok(!fake.fetched.includes("3"));
  } finally {
    ctl.abort();
    await done;
  }
  const state = saved() as { since: number; seen: string[]; threads: Record<string, { messageId: string }> };
  assert.equal(state.since, T0 + 3000);
  assert.deepEqual(state.seen, ["<a@x>", "<b@x>"]);
  assert.equal(state.threads["<a@x>"]?.messageId, "<b@x>");

  // Restarted with the same state: the newest email comes again from the source, but isn't handed over twice.
  const again = factory.create(bridge(), {}, host);
  const ctl2 = new AbortController();
  const events2: BridgeEvent[] = [];
  const done2 = again.connect(ctl2.signal, (e) => events2.push(e));
  try {
    await waitFor(() => fake.lists.length >= 4, "a couple of polls");
    assert.equal(fake.lists.at(-1), T0 + 3000);
    assert.equal(events2.filter((e) => e.kind === "message").length, 0);
  } finally {
    ctl2.abort();
    await done2;
  }
});

test("a refused sign-in stops the bridge; someone else's mailbox is refused", async () => {
  const { factory, fake } = setup();
  fake.refuse = new MailError("signin");
  await assert.rejects(
    factory.create(bridge(), {}).connect(new AbortController().signal, () => {}),
    BridgeAuthError,
  );
  fake.refuse = undefined;
  await assert.rejects(
    factory.create({ ...bridge(), ownerId: "mallory" }, {}).connect(new AbortController().signal, () => {}),
    BridgeAuthError,
  );
});

test("a bridge-wide link routes every chat; the first message of each starts its own thread", async () => {
  const b: Bridge = { ...bridge(), links: [{ chatId: ANY_CHAT, botId: "nova", linkedAt: 0 }] };
  const r = route(b, "<a@x>", "hi", []);
  assert.equal(r.kind, "bots");
  const linked: unknown[] = [];
  const sink = gatewaySink({
    bots: () => [{ id: "nova", name: "Nova" }],
    seesBot: () => true,
    sendMessage: async () => ({ runId: "run-1", entryId: "entry-1", done: Promise.resolve() }),
    subscribe: () => () => {},
    linkThread: (...args) => linked.push(args),
  });
  const reply: Replier = {
    send: async () => ({ chatId: "<a@x>", id: "m" }),
    edit: async () => {},
    limits: EMAIL_LIMITS,
    signal: new AbortController().signal,
  };
  if (r.kind !== "bots") return;
  const d: Delivery = {
    bridge: b,
    link: r.link,
    target: r.targets[0] ?? { botId: "nova" },
    event: {
      kind: "message",
      id: "<a@x>",
      chatId: "<a@x>",
      userId: "ann@example.org",
      chatName: "Plan",
      text: "hi",
      at: 0,
    },
    reply,
  };
  await sink.message(d);
  assert.deepEqual(linked, [["b1", "<a@x>", "nova", "entry-1", "Plan"]]);
  // A chat with its own link goes to its thread and isn't linked again.
  const own: Bridge = {
    ...b,
    links: [...b.links, { chatId: "<a@x>", botId: "nova", threadId: "entry-1", linkedAt: 0 }],
  };
  const r2 = route(own, "<a@x>", "more", []);
  assert.ok(r2.kind === "bots" && r2.targets[0]?.threadId === "entry-1");
  if (r2.kind !== "bots") return;
  await sink.message({ ...d, bridge: own, link: r2.link, target: r2.targets[0] ?? { botId: "nova" } });
  assert.equal(linked.length, 1);
});
