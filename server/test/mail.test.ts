// Mailboxes (#280): the store keyed by person, the IMAP source against a local TLS emulator, Gmail and Outlook
// against recorded answers, the watch loop, aborts, and the password kept out of answers, errors and logs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { GmailSource } from "../src/mail/gmail.ts";
import { ImapSource } from "../src/mail/imap.ts";
import { addMailbox, type MailDeps, sourceFor } from "../src/mail/mailboxes.ts";
import { OutlookSource } from "../src/mail/outlook.ts";
import { tokenFrom } from "../src/mail/rest.ts";
import { mailRoute, readNewMailbox } from "../src/mail/routes.ts";
import { MailError, type MailSource, watch } from "../src/mail/source.ts";
import { MailboxStore } from "../src/mail/store.ts";
import { MemorySecretStore } from "../src/secrets.ts";
import type { MailSummary } from "../src/types.ts";
import { startImapEmulator, TEST_CA } from "./emulators/imap/server.ts";
import { eml, startMailApi } from "./emulators/mail/server.ts";

const PASSWORD = "app-pass-Zq81-hunter";
const TOKEN = "ya29.recorded-test-token";
const T0 = Date.parse("2026-12-01T09:00:00Z");

/** Runs `fn` with console output captured, so a test can show nothing secret was logged. */
async function capturing<T>(fn: () => Promise<T>): Promise<{ value: T; logs: string }> {
  const lines: string[] = [];
  const keep = { warn: console.warn, error: console.error, log: console.log };
  const grab = (...args: unknown[]) => {
    lines.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : String(a))).join(" "));
  };
  console.warn = grab;
  console.error = grab;
  console.log = grab;
  try {
    return { value: await fn(), logs: lines.join("\n") };
  } finally {
    Object.assign(console, keep);
  }
}

function deps(over: Partial<MailDeps> = {}): MailDeps & { secrets: MemorySecretStore } {
  const secrets = new MemorySecretStore();
  return {
    secrets,
    store: new MailboxStore(":memory:", secrets),
    tokens: async () => TOKEN,
    hasConnector: (id) => id === "google-1" || id === "ms-1",
    imapTls: { ca: TEST_CA },
    now: () => T0,
    ...over,
  };
}

const signal = () => new AbortController().signal;
const imapInput = (port: number, password = PASSWORD) => ({
  kind: "imap" as const,
  address: "sam@example.com",
  host: "127.0.0.1",
  port,
  password,
});

// ---------- store

test("a person sees only their mailboxes", async () => {
  const imap = await startImapEmulator({ user: "sam@example.com", pass: PASSWORD });
  const d = deps();
  try {
    const mine = await addMailbox(d, "ana", imapInput(imap.port), signal());
    assert.equal(d.store.list("ana").length, 1);
    assert.deepEqual(d.store.list("ben"), []);
    assert.equal(d.store.get("ben", mine.id), undefined);
    assert.throws(() => d.store.remove("ben", mine.id), /isn't connected/);
    assert.equal(d.store.byId(mine.id)?.ownerId, "ana");
    // The same address twice is refused.
    await assert.rejects(addMailbox(d, "ana", imapInput(imap.port), signal()), /already connected/);
  } finally {
    await imap.close();
  }
});

test("the password is in the secret store only, and goes with the mailbox", async () => {
  const imap = await startImapEmulator({ user: "sam@example.com", pass: PASSWORD });
  const d = deps();
  try {
    const m = await addMailbox(d, "ana", imapInput(imap.port), signal());
    assert.equal(m.secretRef, `mailbox:${m.id}`);
    assert.equal(d.secrets.get(m.secretRef), PASSWORD);
    assert.ok(!JSON.stringify(d.store.list("ana")).includes(PASSWORD));
    d.store.remove("ana", m.id);
    assert.equal(d.secrets.get(m.secretRef), undefined);
  } finally {
    await imap.close();
  }
});

test("a wrong password is refused, nothing is saved, and it's never shown", async () => {
  const imap = await startImapEmulator({ user: "sam@example.com", pass: PASSWORD });
  const d = deps();
  const wrong = "wrong-Secret-9931";
  try {
    const { value: r, logs } = await capturing(() =>
      mailRoute(d, "ana", "POST", [], imapInput(imap.port, wrong), signal()),
    );
    assert.equal(r.status, 502);
    assert.equal((r.body as { reason: string }).reason, "signin");
    for (const text of [JSON.stringify(r.body), logs, imap.commands.join("\n")]) {
      assert.ok(!text.includes(wrong), `the password showed up in: ${text}`);
      assert.ok(!text.includes(PASSWORD));
    }
    assert.deepEqual(d.store.list("ana"), []);
    assert.equal(d.secrets.values.size, 0);
  } finally {
    await imap.close();
  }
});

// ---------- routes

test("the routes add, check and remove an IMAP mailbox", async () => {
  const imap = await startImapEmulator({ user: "sam@example.com", pass: PASSWORD });
  let now = T0;
  const d = deps({ now: () => now });
  try {
    const added = await mailRoute(d, "owner", "POST", [], imapInput(imap.port), signal());
    assert.equal(added.status, 201);
    const body = added.body as Record<string, unknown>;
    assert.equal(body.address, "sam@example.com");
    assert.equal(body.checkedAt, T0);
    assert.equal(body.secretRef, undefined);
    assert.ok(!JSON.stringify(body).includes(PASSWORD));
    const id = String(body.id);
    const list = await mailRoute(d, "owner", "GET", [], {}, signal());
    assert.equal((list.body as unknown[]).length, 1);
    assert.ok(!JSON.stringify(list.body).includes("mailbox:"));
    now = T0 + 60_000;
    const checked = await mailRoute(d, "owner", "POST", [id, "check"], {}, signal());
    assert.equal(checked.status, 200);
    assert.equal((checked.body as { checkedAt: number }).checkedAt, T0 + 60_000);
    assert.equal((await mailRoute(d, "other", "POST", [id, "check"], {}, signal())).status, 404);
    assert.equal((await mailRoute(d, "owner", "DELETE", [id], {}, signal())).status, 204);
    assert.equal((await mailRoute(d, "owner", "DELETE", [id], {}, signal())).status, 404);
  } finally {
    await imap.close();
  }
});

test("the routes refuse bad input with a reason", async () => {
  const d = deps();
  const bad = async (body: unknown) => {
    const r = await mailRoute(d, "owner", "POST", [], body, signal());
    assert.equal(r.status, 400, JSON.stringify(body));
    return String((r.body as { error: string }).error);
  };
  assert.match(await bad({ kind: "pop3" }), /kind/);
  assert.match(await bad({ kind: "imap", address: "x@y.z", host: "h" }), /password/);
  assert.match(await bad({ ...imapInput(993), address: "not-an-address" }), /doesn't look right/);
  assert.match(await bad({ ...imapInput(993), host: "imaps://imap.example.com" }), /mail server/);
  assert.match(await bad({ ...imapInput(993), port: 70000 }), /port/);
  assert.match(await bad({ kind: "gmail", connectorId: "nope" }), /Connect your Google account/);
  assert.equal(readNewMailbox([]), "Send the mailbox as a JSON object.");
});

// ---------- IMAP

const invoice = () => eml("invoice.eml");
const newsletter = () => eml("newsletter.eml");

test("IMAP lists and fetches over TLS, read-only", async () => {
  const imap = await startImapEmulator({ user: "sam@example.com", pass: PASSWORD });
  imap.add(newsletter(), new Date(T0 - 60 * 60_000));
  imap.add(invoice(), new Date(T0 + 1000));
  const source = new ImapSource({
    host: "127.0.0.1",
    port: imap.port,
    user: "sam@example.com",
    pass: PASSWORD,
    tls: { ca: TEST_CA },
    label: "t",
  });
  try {
    assert.deepEqual(await source.check(signal()), { address: "sam@example.com" });
    const list = await source.list(T0, signal());
    assert.equal(list.length, 1, "the older message is left out");
    const [first] = list;
    assert.ok(first);
    assert.deepEqual(first, {
      id: "2",
      messageId: "<invoice-42@billing.example.com>",
      from: "billing@example.com",
      fromName: "Billing Team",
      subject: "Invoice 42 is ready",
      date: T0 + 1000,
      to: ["sam@example.com"],
    });
    const full = await source.fetch(first.id, signal());
    assert.match(full.text, /invoice 42 is attached/);
    assert.equal(full.attachments.length, 1);
    assert.equal(full.attachments[0]?.name, "invoice-42.csv");
    assert.equal(Buffer.from(full.attachments[0]?.content ?? []).toString(), "item,amount\nhosting,120\n");
    assert.ok(
      imap.commands.some((c) => / EXAMINE /i.test(c)),
      "the inbox is opened read-only",
    );
    assert.ok(!imap.commands.some((c) => / SELECT /i.test(c)));
    assert.ok(
      imap.commands.some((c) => /HEADER\.FIELDS/i.test(c)),
      "lists read headers only",
    );
  } finally {
    await source.close();
    await imap.close();
  }
});

test("IMAP refuses a server without TLS", async () => {
  const plain = await startImapEmulator({ user: "sam@example.com", pass: PASSWORD, plain: true });
  const source = new ImapSource({
    host: "127.0.0.1",
    port: plain.port,
    user: "sam@example.com",
    pass: PASSWORD,
    label: "t",
  });
  try {
    const { value: err, logs } = await capturing(() =>
      source.check(signal()).then(
        () => undefined,
        (e: unknown) => e,
      ),
    );
    assert.ok(err instanceof MailError);
    assert.notEqual(err.reason, "signin");
    assert.ok(!plain.commands.some((c) => /LOGIN/.test(c)), "the password never went over plain text");
    assert.ok(!logs.includes(PASSWORD));
  } finally {
    await source.close();
    await plain.close();
  }
});

test("IMAP: an untrusted certificate is refused", async () => {
  const imap = await startImapEmulator({ user: "sam@example.com", pass: PASSWORD });
  const source = new ImapSource({
    host: "127.0.0.1",
    port: imap.port,
    user: "sam@example.com",
    pass: PASSWORD,
    label: "t",
  });
  try {
    const { value: err } = await capturing(() =>
      source.check(signal()).then(
        () => undefined,
        (e: unknown) => e,
      ),
    );
    assert.ok(err instanceof MailError);
    assert.equal(err.reason, "unreachable");
    assert.ok(!imap.commands.some((c) => /LOGIN/.test(c)));
  } finally {
    await source.close();
    await imap.close();
  }
});

test("an aborted IMAP call stops and closes its connection", async () => {
  const imap = await startImapEmulator({ user: "sam@example.com", pass: PASSWORD });
  const source = new ImapSource({
    host: "127.0.0.1",
    port: imap.port,
    user: "sam@example.com",
    pass: PASSWORD,
    tls: { ca: TEST_CA },
    label: "t",
  });
  try {
    await source.check(signal());
    const ac = new AbortController();
    const waiting = source.wait(ac.signal, 60_000);
    await until(() => imap.commands.some((c) => / IDLE$/.test(c)));
    const started = Date.now();
    ac.abort();
    await assert.rejects(waiting, { name: "AbortError" });
    assert.ok(Date.now() - started < 1000);
    await until(() => imap.connections() === 0);
    await assert.rejects(source.list(T0, ac.signal), { name: "AbortError" });
  } finally {
    await source.close();
    await imap.close();
  }
});

async function until(ok: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 10));
  }
}

// ---------- watch

test("watch uses IDLE: new mail comes at once", async () => {
  const imap = await startImapEmulator({ user: "sam@example.com", pass: PASSWORD });
  const d = deps();
  const m = await addMailbox(d, "owner", imapInput(imap.port), signal());
  const source = sourceFor(d, m);
  const seen: MailSummary[] = [];
  const ac = new AbortController();
  const sleeps: number[] = [];
  const done = watch(source, {
    since: T0,
    signal: ac.signal,
    onMessage: (s) => {
      seen.push(s);
    },
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  try {
    await until(() => imap.commands.some((c) => / IDLE$/.test(c)));
    imap.add(invoice(), new Date(T0 + 5000));
    await until(() => seen.length === 1);
    assert.equal(seen[0]?.subject, "Invoice 42 is ready");
    assert.deepEqual(sleeps, [], "no polling while IDLE works");
  } finally {
    ac.abort();
    await done;
    await until(() => imap.connections() === 0);
    await imap.close();
  }
});

test("watch polls every two minutes without IDLE", async () => {
  const imap = await startImapEmulator({ user: "sam@example.com", pass: PASSWORD, idle: false });
  const d = deps();
  const m = await addMailbox(d, "owner", imapInput(imap.port), signal());
  const seen: string[] = [];
  const sleeps: number[] = [];
  const ac = new AbortController();
  let wake: (() => void) | undefined;
  const done = watch(sourceFor(d, m), {
    since: T0,
    signal: ac.signal,
    onMessage: (s) => {
      seen.push(s.messageId);
    },
    sleep: (ms) =>
      new Promise((resolve) => {
        sleeps.push(ms);
        wake = resolve;
      }),
  });
  try {
    await until(() => sleeps.length === 1);
    assert.equal(sleeps[0], 2 * 60_000);
    imap.add(invoice(), new Date(T0 + 5000));
    wake?.();
    await until(() => seen.length === 1);
    assert.deepEqual(seen, ["<invoice-42@billing.example.com>"]);
  } finally {
    ac.abort();
    wake?.();
    await done;
    await imap.close();
  }
});

test("watch keeps going after a failed look, and stops when aborted", async () => {
  let calls = 0;
  const errors: unknown[] = [];
  const ac = new AbortController();
  const source: MailSource = {
    check: async () => ({ address: "a@b.c" }),
    list: async () => {
      calls++;
      if (calls === 1) throw new MailError("unreachable");
      if (calls === 3) ac.abort();
      return [];
    },
    fetch: async () => {
      throw new Error("unused");
    },
  };
  await watch(source, {
    since: 0,
    signal: ac.signal,
    onMessage: () => undefined,
    onError: (e) => errors.push(e),
    sleep: async () => undefined,
  });
  assert.equal(calls, 3);
  assert.equal(errors.length, 1);
});

// ---------- Gmail and Outlook

test("Gmail lists and fetches with the connector's token", async () => {
  const api = await startMailApi("gmail", TOKEN);
  const source = new GmailSource({ connectorId: "google-1", tokens: async () => TOKEN, label: "t", base: api.base });
  try {
    assert.deepEqual(await source.check(signal()), { address: "sam@example.com" });
    const list = await source.list(T0, signal());
    assert.deepEqual(
      list.map((m) => [m.id, m.messageId, m.from, m.date]),
      [
        ["18d0c2b7e5a1f001", "<invoice-42@billing.example.com>", "billing@example.com", T0],
        ["18d0c2b7e5a1f002", "<weekly-7@news.example.org>", "news@example.org", T0 + 30 * 60_000],
      ],
    );
    assert.equal((await source.list(T0 + 60_000, signal())).length, 1, "older mail is left out");
    const html = await source.fetch("18d0c2b7e5a1f002", signal());
    assert.match(html.text, /Five things to read this week/);
    const full = await source.fetch("18d0c2b7e5a1f001", signal());
    assert.equal(full.attachments[0]?.name, "invoice-42.csv");
    assert.ok(api.requests.some((r) => r.includes("q=in%3Ainbox")));
    await assert.rejects(source.fetch("../profile", signal()), MailError);
  } finally {
    await api.close();
  }
});

test("Outlook lists and fetches with the connector's token", async () => {
  const api = await startMailApi("graph", TOKEN);
  const source = new OutlookSource({ connectorId: "ms-1", tokens: async () => TOKEN, label: "t", base: api.base });
  try {
    assert.deepEqual(await source.check(signal()), { address: "sam@contoso.com" });
    const list = await source.list(T0, signal());
    assert.deepEqual(
      list.map((m) => [m.messageId, m.from, m.fromName, m.date]),
      [
        ["<invoice-42@billing.example.com>", "billing@example.com", "Billing Team", T0],
        ["<weekly-7@news.example.org>", "news@example.org", "News", T0 + 30 * 60_000],
      ],
    );
    const full = await source.fetch(list[0]?.id ?? "", signal());
    assert.match(full.text, /invoice 42 is attached/);
    assert.equal(full.date, T0);
    assert.ok(api.requests.some((r) => r.includes("receivedDateTime%20ge%202026-12-01T09%3A00%3A00.000Z")));
  } finally {
    await api.close();
  }
});

test("an expired token reads as a sign-in problem, without the token or the server's words", async () => {
  for (const kind of ["gmail", "graph"] as const) {
    const api = await startMailApi(kind, "the-right-token");
    const opts = { connectorId: "c", tokens: async () => TOKEN, label: "t", base: api.base };
    const source = kind === "gmail" ? new GmailSource(opts) : new OutlookSource(opts);
    try {
      const { value: err, logs } = await capturing(() =>
        source.check(signal()).then(
          () => undefined,
          (e: unknown) => e,
        ),
      );
      assert.ok(err instanceof MailError);
      assert.equal(err.reason, "signin");
      assert.ok(!err.message.includes(TOKEN) && !logs.includes(TOKEN));
      assert.ok(!/invalid authentication|has expired or is not yet valid/i.test(err.message));
    } finally {
      await api.close();
    }
  }
});

test("Gmail and Outlook mailboxes are added through their connector", async () => {
  const gmail = await startMailApi("gmail", TOKEN);
  const graph = await startMailApi("graph", TOKEN);
  const d = deps({ gmailBase: gmail.base, graphBase: graph.base });
  try {
    const g = await addMailbox(d, "owner", { kind: "gmail", connectorId: "google-1" }, signal());
    assert.deepEqual([g.address, g.secretRef], ["sam@example.com", "connector:google-1"]);
    const o = await addMailbox(d, "owner", { kind: "outlook", connectorId: "ms-1" }, signal());
    assert.equal(o.address, "sam@contoso.com");
    assert.ok(sourceFor(d, o) instanceof OutlookSource);
    assert.equal(d.store.password(g), undefined);
  } finally {
    await gmail.close();
    await graph.close();
  }
});

test("an aborted REST call stops", async () => {
  const ac = new AbortController();
  const source = new GmailSource({
    connectorId: "c",
    tokens: async () => TOKEN,
    label: "t",
    fetch: (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      }),
  });
  const pending = source.check(ac.signal);
  ac.abort();
  await assert.rejects(pending, { name: "AbortError" });
});

test("a connector without a token reads as not signed in", () => {
  assert.throws(
    () => tokenFrom(undefined),
    (e: unknown) => e instanceof MailError && e.reason === "signin",
  );
  assert.equal(tokenFrom({ access_token: "x" }), "x");
});
