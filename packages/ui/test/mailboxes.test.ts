// Settings › Mailboxes and the routine editor's email trigger (#282): the add form per kind, row lines, the trigger's
// fields and checks, what a save sends, and the history of runs and skipped emails.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { PublicMailbox, PublicRoutine } from "../../contracts/src/index.ts";
import {
  accountsFor,
  checkedText,
  emptyMailbox,
  mailAccounts,
  mailboxLine,
  mailboxProblems,
  mailboxToNew,
  sendProblem,
  smtpProblems,
} from "../src/mail/mailbox-view.ts";
import {
  emailText,
  formFrom,
  formProblems,
  formToChange,
  formToNew,
  historyLines,
  routineLabel,
  routineSubtitle,
  senderList,
} from "../src/routines/routine-form.ts";

const NOW = new Date(2026, 11, 2, 12, 0).getTime();

test("the add form: IMAP needs an address, a server, a port and an app password", () => {
  const empty = mailboxProblems(emptyMailbox());
  assert.deepEqual(Object.keys(empty).sort(), ["address", "host", "password"]);
  const ok = { ...emptyMailbox(), address: "sam@example.com", host: "imap.example.com", password: "abcd efgh" };
  assert.deepEqual(mailboxProblems(ok), {});
  assert.match(mailboxProblems({ ...ok, host: "imaps://imap.example.com" }).host ?? "", /Just the server's name/);
  assert.match(mailboxProblems({ ...ok, port: "99999" }).port ?? "", /usually 993/);
  assert.deepEqual(mailboxToNew({ ...ok, address: " sam@example.com ", username: "" }), {
    kind: "imap",
    address: "sam@example.com",
    host: "imap.example.com",
    port: 993,
    password: "abcd efgh",
  });
  assert.equal((mailboxToNew({ ...ok, username: "sam" }) as { username?: string }).username, "sam");
});

test("SMTP server is optional on add and checked when given (#387)", () => {
  const ok = { ...emptyMailbox(), address: "sam@example.com", host: "imap.example.com", password: "pw" };
  assert.equal(ok.smtpPort, "465");
  assert.deepEqual(mailboxProblems({ ...ok, smtpPort: "" }), {}, "no server, so the port isn't checked");
  assert.match(mailboxProblems({ ...ok, smtpHost: "smtp://x" }).smtpHost ?? "", /Just the server's name/);
  assert.match(mailboxProblems({ ...ok, smtpHost: "smtp.example.com", smtpPort: "0" }).smtpPort ?? "", /465 or 587/);
  const sent = mailboxToNew({ ...ok, smtpHost: " smtp.example.com ", smtpPort: "587" });
  assert.deepEqual(
    [(sent as { smtpHost?: string }).smtpHost, (sent as { smtpPort?: number }).smtpPort],
    ["smtp.example.com", 587],
  );
  assert.equal("smtpHost" in mailboxToNew(ok), false);
  // On a row, the server is needed.
  assert.match(smtpProblems("", "465", true).smtpHost ?? "", /Give the SMTP server/);
  assert.deepEqual(smtpProblems("smtp.example.com", "465", true), {});
});

test("mailboxes that can't send say how to fix it (#387)", () => {
  const m = (kind: PublicMailbox["kind"], canSend?: boolean): PublicMailbox => ({
    id: "m",
    ownerId: "o",
    kind,
    address: "a@example.com",
    createdAt: 0,
    ...(canSend === undefined ? {} : { canSend }),
  });
  assert.equal(sendProblem(m("gmail", true)), undefined);
  assert.equal(sendProblem(m("gmail")), undefined, "an older gateway that doesn't say");
  assert.match(sendProblem(m("gmail", false)) ?? "", /^Reconnect to allow sending.*Google.*Connected apps/);
  assert.match(sendProblem(m("outlook", false)) ?? "", /^Reconnect to allow sending.*Microsoft/);
  assert.match(sendProblem(m("imap", false)) ?? "", /SMTP server/);
});

test("the add form: Gmail and Outlook pick a connected account", () => {
  const gmail = { ...emptyMailbox(), kind: "gmail" as const };
  assert.match(mailboxProblems(gmail).connectorId ?? "", /Google account/);
  assert.match(mailboxProblems({ ...gmail, kind: "outlook" }).connectorId ?? "", /Microsoft account/);
  assert.deepEqual(mailboxToNew({ ...gmail, connectorId: "c1", password: "ignored" }), {
    kind: "gmail",
    connectorId: "c1",
  });
});

test("the account picker: Google and Microsoft with mail, by address and kind, then connected apps", () => {
  const all = mailAccounts(
    [
      { id: "g1", provider: "google", name: "Google (work)", groups: ["mail", "files"], account: "sam@example.com" },
      { id: "g2", provider: "google", name: "Google (files)", groups: ["files"] },
      { id: "m1", provider: "microsoft", name: "Microsoft", groups: ["mail"] },
      { id: "o1", provider: "openapi", name: "Billing API" },
    ],
    [{ id: "c1", name: "My MCP mail" }],
  );
  assert.deepEqual(all, [
    { id: "g1", name: "sam@example.com (Google (work))", kind: "gmail" },
    { id: "m1", name: "Microsoft", kind: "outlook" },
    { id: "c1", name: "My MCP mail" },
  ]);
  assert.deepEqual(
    accountsFor(all, "gmail").map((a) => a.id),
    ["g1", "c1"],
  );
  assert.deepEqual(
    accountsFor(all, "outlook").map((a) => a.id),
    ["m1", "c1"],
  );
});

test("a mailbox's row line names its kind, server and last check", () => {
  const m: PublicMailbox = {
    id: "m1",
    ownerId: "owner",
    kind: "imap",
    address: "sam@example.com",
    host: "imap.example.com",
    createdAt: 0,
    checkedAt: NOW - 5 * 60_000,
  };
  assert.equal(mailboxLine(m, NOW), "IMAP · imap.example.com · Checked 5 min ago");
  assert.equal(mailboxLine({ ...m, kind: "gmail", checkedAt: NOW }, NOW), "Gmail · Checked just now");
  assert.equal(checkedText(undefined, NOW), "Not checked yet");
  assert.equal(checkedText(NOW - 3 * 60 * 60_000, NOW), "Checked 3 h ago");
});

const base: PublicRoutine = {
  id: "r1",
  botId: "nova",
  name: "Invoices",
  prompt: "File the invoice.",
  webhook: false,
  paused: false,
  createdAt: 0,
  email: { mailboxId: "m1", from: ["@billing.example.com"], subjectContains: "invoice" },
};

test("the email trigger: fields from a routine, checks, and what a save sends", () => {
  const form = formFrom(base);
  assert.equal(form.email, true);
  assert.equal(form.senders, "@billing.example.com");
  assert.equal(form.subject, "invoice");
  assert.deepEqual(formProblems(form), {}, "an email trigger alone is enough to run");
  assert.deepEqual(formToChange(form, base), {}, "nothing changed, nothing sent");

  assert.match(formProblems({ ...form, mailboxId: "" }).mailbox ?? "", /Pick a mailbox/);
  assert.match(formProblems({ ...form, senders: " " }).senders ?? "", /Add who the email comes from/);
  assert.match(formProblems({ ...form, senders: "bob" }).senders ?? "", /"bob" isn't an address/);
  assert.match(formProblems({ ...form, email: false }).schedule ?? "", /never run/);

  assert.deepEqual(senderList("Ana@Example.com; @billing.example.com, ana@example.com"), [
    "ana@example.com",
    "@billing.example.com",
  ]);
  assert.deepEqual(formToChange({ ...form, saveAttachments: true, senders: "a@b.co, @c.co" }, base), {
    email: { mailboxId: "m1", from: ["a@b.co", "@c.co"], subjectContains: "invoice", saveAttachments: true },
  });
  assert.deepEqual(formToChange({ ...form, email: false, kind: "daily" }, base).email, null, "off removes it");

  const fresh = { ...formFrom(), kind: "none" as const, name: "A", prompt: "B", email: true, mailboxId: "m1" };
  assert.deepEqual(formToNew({ ...fresh, senders: "ana@example.com" }), {
    name: "A",
    prompt: "B",
    email: { mailboxId: "m1", from: ["ana@example.com"] },
  });
});

test("lists and labels say when email starts a routine", () => {
  assert.equal(routineSubtitle(base, NOW), "When email from @billing.example.com arrives");
  assert.equal(emailText({ mailboxId: "m1", from: ["a@b.co", "c@d.co"] }), "When email from 2 senders arrives");
  assert.equal(routineSubtitle({ ...base, paused: true }, NOW), "Paused");
  assert.equal(
    routineLabel({ id: "r1", name: "Invoices", trigger: "email", late: true }),
    "Routine · Invoices · email · late",
  );
});

test("the history shows email runs and skipped emails, newest first", () => {
  const lines = historyLines(
    [
      {
        at: NOW - 60_000,
        trigger: "email",
        skipped: "rate",
        email: { from: "bills@example.com", subject: "Invoice 43" },
      },
      {
        at: NOW - 120_000,
        trigger: "email",
        runId: "x",
        late: true,
        email: { from: "bills@example.com", subject: "" },
      },
      { at: NOW - 180_000, trigger: "manual", runId: "y" },
    ],
    NOW,
  );
  assert.equal(lines.length, 3);
  assert.match(lines[0] ?? "", /^Today 11:59 · Skipped: 20 runs this hour · from bills@example\.com · Invoice 43$/);
  assert.match(lines[1] ?? "", /^Today 11:58 · Email from bills@example\.com · \(no subject\) · late$/);
  assert.match(lines[2] ?? "", /^Today 11:57 · Run now$/);
  assert.deepEqual(historyLines(undefined, NOW), []);
});

test("routine history: a run picked up after a restart says so, and a run that failed says so (#371)", () => {
  const [resumed, failed] = historyLines(
    [
      { at: NOW - 60_000, trigger: "schedule", runId: "b", resumed: true, resumes: "a", outcome: "finished" },
      { at: NOW - 120_000, trigger: "manual", runId: "c", outcome: "failed" },
    ],
    NOW,
  );
  assert.match(resumed ?? "", /On schedule · picked up after a restart$/);
  assert.match(failed ?? "", /Run now · failed$/);
});
