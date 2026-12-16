// Team polish (#398): the team's name and settings, last activity, invites with a role, expiry and address, and
// handing the team to someone else.
import assert from "node:assert/strict";
import { test } from "node:test";
import { AuthStore } from "../src/auth/store.ts";
import type { MailDeps } from "../src/mail/mailboxes.ts";
import type { SendDeps, SmtpOptions } from "../src/mail/send.ts";
import { MailboxStore } from "../src/mail/store.ts";
import { MemorySecretStore } from "../src/secrets.ts";
import type { Account, NewInvite, NewInvites, TeamState } from "../src/types.ts";
import { member, owner, PASSWORD, post, type Signed, withTeamGateway } from "./team-helpers.ts";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const put = (body: unknown, headers: Record<string, string>) => ({ ...post(body, headers), method: "PUT" });

test("team store: last activity moves at most once a minute; ownership moves and the old owner becomes admin", () => {
  let now = 10 * DAY;
  const auth = new AuthStore(":memory:", () => now);
  try {
    const mia = auth.createAccount("Mia", "h");
    assert.equal(mia.lastActiveAt, new Date(now).toISOString());
    const { token } = auth.startCookieSession(mia.id);
    const signedIn = now;
    now += 30_000;
    auth.sessionFor(token, "cookie");
    assert.equal(auth.account(mia.id)?.lastActiveAt, new Date(signedIn).toISOString(), "moved within a minute");
    now += MINUTE;
    auth.sessionFor(token, "cookie");
    assert.equal(auth.account(mia.id)?.lastActiveAt, new Date(now).toISOString());

    const inv = auth.newInvite(mia.id, { role: "admin", days: 1 });
    const cy = auth.joinWithInvite(inv.token, "Cy", "h");
    assert.equal(cy.role, "admin", "joins with the invite's role");
    assert.throws(() => auth.newInvite(mia.id, { days: 31 }), /1 to 30 days/);
    assert.throws(() => auth.newInvite(mia.id, { days: 0 }), /1 to 30 days/);

    assert.equal(auth.transferOwnership(cy.id).role, "owner");
    assert.equal(auth.ownerId(), cy.id);
    assert.equal(auth.account(mia.id)?.role, "admin");
    assert.throws(() => auth.transferOwnership(cy.id), /already own/);
  } finally {
    auth.close();
  }
});

test("team store: name and settings have defaults and are kept", () => {
  const auth = new AuthStore(":memory:");
  try {
    assert.equal(auth.teamName(), "My team");
    assert.deepEqual(auth.teamSettings(), {
      invitesByAdminsOnly: true,
      membersEditTeamBots: false,
      inviteMailboxId: null,
    });
    auth.setTeamName("  Studio  ");
    auth.setTeamSettings({ membersEditTeamBots: true });
    assert.equal(auth.teamName(), "Studio");
    assert.equal(auth.teamSettings().membersEditTeamBots, true);
    assert.equal(auth.teamSettings().invitesByAdminsOnly, true);
    assert.throws(() => auth.setTeamName(" "), /1 to 60/);
  } finally {
    auth.close();
  }
});

test("team http: name, settings, roles on invites, expiry bounds and who may invite", async () => {
  await withTeamGateway(async ({ base }) => {
    const mia = await owner(base);
    const bo = await member(base, mia, "Bo");
    const team = async (who: Signed) =>
      (await (await fetch(`${base}/api/v1/team`, { headers: who.headers })).json()) as TeamState;

    const seen = await team(mia);
    assert.equal(seen.name, "My team");
    assert.equal(seen.settings.invitesByAdminsOnly, true);
    assert.ok(seen.people.every((p) => typeof p.lastActiveAt === "string"));

    assert.equal((await fetch(`${base}/api/v1/team`, put({ name: "Nope" }, bo.headers))).status, 403);
    const named = await fetch(`${base}/api/v1/team`, put({ name: "Studio", invitesByAdminsOnly: false }, mia.headers));
    assert.equal(named.status, 200);
    assert.equal((await team(bo)).name, "Studio");
    assert.equal((await fetch(`${base}/api/v1/team`, put({ membersEditTeamBots: "yes" }, mia.headers))).status, 400);

    // Members may now invite members, but not admins, and see only their own invites.
    const invites = `${base}/api/v1/team/invites`;
    assert.equal((await fetch(invites, post({ role: "admin" }, bo.headers))).status, 403);
    const boInv = await fetch(invites, post({ role: "member", expiresInDays: 3 }, bo.headers));
    assert.equal(boInv.status, 201);
    const made = (await boInv.json()) as NewInvite;
    assert.equal(Date.parse(made.invite.expiresAt) - Date.parse(made.invite.createdAt), 3 * DAY);
    assert.deepEqual(
      (await team(bo)).invites.map((i) => i.id),
      [made.invite.id],
    );
    assert.equal((await fetch(`${invites}/${made.invite.id}`, { method: "DELETE", headers: bo.headers })).status, 204);

    for (const expiresInDays of [0, 31, 2.5, "7"]) {
      assert.equal((await fetch(invites, post({ expiresInDays }, mia.headers))).status, 400, String(expiresInDays));
    }
    const adminInv = (await (await fetch(invites, post({ role: "admin" }, mia.headers))).json()) as NewInvite;
    assert.equal(adminInv.invite.role, "admin");
    assert.equal(Date.parse(adminInv.invite.expiresAt) - Date.parse(adminInv.invite.createdAt), 7 * DAY);
    const joined = await fetch(
      `${base}/api/v1/auth/join`,
      post({ token: adminInv.token, name: "Cy", password: PASSWORD }),
    );
    assert.equal(((await joined.json()) as { account: Account }).account.role, "admin");
  });
});

test("team http: only the owner hands the team over, and the old owner becomes an admin", async () => {
  await withTeamGateway(async ({ base, auth }) => {
    const mia = await owner(base);
    const bo = await member(base, mia, "Bo");
    const to = (who: Signed, userId: unknown) => fetch(`${base}/api/v1/team/owner`, post({ userId }, who.headers));
    assert.equal((await to(bo, bo.id)).status, 403);
    assert.equal((await to(mia, "nobody")).status, 404);
    assert.equal((await to(mia, bo.id)).status, 200);
    assert.equal(auth.ownerId(), bo.id);
    assert.equal(auth.account(mia.id)?.role, "admin");
    assert.equal((await to(mia, mia.id)).status, 403, "an admin can't take it back");
  });
});

test("team store: the old owner keeps what was theirs by rule; it passes on only if they leave", () => {
  const auth = new AuthStore(":memory:");
  try {
    const mia = auth.createAccount("Mia", "h");
    const bo = auth.joinWithInvite(auth.newInvite(mia.id).token, "Bo", "h");
    const cy = auth.joinWithInvite(auth.newInvite(mia.id).token, "Cy", "h");
    auth.setOwnership("bot", "null-owned", { ownerId: null, visibility: "private" });
    auth.setTeamSettings({ inviteMailboxId: "mb1" });
    assert.equal(auth.unrecordedOwnerId(), mia.id);
    auth.transferOwnership(bo.id);
    assert.equal(auth.unrecordedOwnerId(), mia.id, "Mia keeps it");
    assert.equal(auth.ownership("bot", "null-owned")?.ownerId, mia.id, "recorded on ownerless rows");
    assert.equal(auth.teamSettings().inviteMailboxId, null, "Mia's mailbox no longer sends invites");
    auth.transferOwnership(cy.id);
    assert.equal(auth.unrecordedOwnerId(), mia.id, "still Mia after a second hand-over");
    auth.removePerson(mia.id);
    assert.equal(auth.unrecordedOwnerId(), cy.id, "when Mia leaves, it's the owner's, as her other things are");
  } finally {
    auth.close();
  }
});

test("team http: after a hand-over the old owner keeps their bots, mailboxes and data; the new owner gets none", async () => {
  const store = new MailboxStore(":memory:", new MemorySecretStore());
  store.insert(
    {
      id: "mb1",
      ownerId: "owner",
      kind: "imap",
      address: "mia@example.com",
      secretRef: "mailbox:mb1",
      host: "imap.example.com",
      createdAt: 0,
    },
    "app-password",
  );
  const mail: MailDeps = { store, tokens: async () => "t", hasConnector: () => false };
  try {
    await withTeamGateway(
      async ({ base }) => {
        const mia = await owner(base);
        const bo = await member(base, mia, "Bo");
        const bots = async (who: Signed) =>
          ((await (await fetch(`${base}/api/v1/bots`, { headers: who.headers })).json()) as { id: string }[]).map(
            (b) => b.id,
          );
        const mailboxes = async (who: Signed) =>
          ((await (await fetch(`${base}/api/v1/mailboxes`, { headers: who.headers })).json()) as { id: string }[]).map(
            (m) => m.id,
          );
        assert.ok((await bots(mia)).includes("nova"));
        assert.deepEqual(await mailboxes(mia), ["mb1"]);
        assert.equal((await fetch(`${base}/api/v1/team/owner`, post({ userId: bo.id }, mia.headers))).status, 200);
        // Nova has no ownership row and mb1 sits under the "owner" key: both stay Mia's.
        assert.ok((await bots(mia)).includes("nova"));
        assert.ok(!(await bots(bo)).includes("nova"));
        assert.deepEqual(await mailboxes(mia), ["mb1"]);
        assert.deepEqual(await mailboxes(bo), []);
      },
      () => ({ mail }),
    );
  } finally {
    store.close();
  }
});

test("team http: invites by email are sent from the chosen mailbox, or come back as links", async () => {
  const sent: { opts: SmtpOptions; raw: string; to: string[] }[] = [];
  let refuse = false;
  const store = new MailboxStore(":memory:", new MemorySecretStore());
  store.insert(
    {
      id: "mb1",
      ownerId: "owner",
      kind: "imap",
      address: "mia@example.com",
      secretRef: "mailbox:mb1",
      host: "imap.example.com",
      smtpHost: "smtp.example.com",
      createdAt: 0,
    },
    "app-password",
  );
  const mail: MailDeps & SendDeps = {
    store,
    tokens: async () => "t",
    hasConnector: () => false,
    smtp: async (opts, message, envelope) => {
      if (refuse) throw Object.assign(new Error("no"), { code: "EAUTH" });
      sent.push({ opts, raw: message.toString("utf8"), to: envelope.to });
    },
  };
  try {
    await withTeamGateway(
      async ({ base }) => {
        const mia = await owner(base);
        const bo = await member(base, mia, "Bo");
        const invites = `${base}/api/v1/team/invites`;
        const ask = async (emails: unknown) => fetch(invites, post({ emails, role: "member" }, mia.headers));

        // No mailbox chosen: one link per address, nothing sent.
        const links = (await (await ask(["a@example.com", "A@example.com", "b@example.com"])).json()) as NewInvites;
        assert.deepEqual(
          links.invites.map((i) => [i.invite.email, i.invite.sentBy]),
          [
            ["a@example.com", "link"],
            ["b@example.com", "link"],
          ],
        );
        assert.equal(sent.length, 0);
        assert.equal((await ask(["not an address"])).status, 400);
        assert.equal((await ask([])).status, 400);

        // Only the owner chooses the mailbox, and only one of theirs.
        const choose = (who: Signed, id: unknown) =>
          fetch(`${base}/api/v1/team`, put({ inviteMailboxId: id }, who.headers));
        await fetch(`${base}/api/v1/team/people/${bo.id}/role`, put({ role: "admin" }, mia.headers));
        assert.equal((await choose(bo, "mb1")).status, 403);
        assert.equal((await choose(mia, "elsewhere")).status, 400);
        assert.equal((await choose(mia, "mb1")).status, 200);

        const mailed = (await (await ask(["c@example.com"])).json()) as NewInvites;
        assert.equal(mailed.invites[0]?.invite.sentBy, "email");
        assert.equal(sent.length, 1);
        assert.deepEqual(sent[0]?.to, ["c@example.com"]);
        assert.ok(sent[0]?.raw.includes("Join My team on SmartyPrompts"));
        const listed = (await (await fetch(`${base}/api/v1/team`, { headers: mia.headers })).json()) as TeamState;
        assert.equal(listed.invites.find((i) => i.email === "c@example.com")?.sentBy, "email");

        // A refused send still gives the link, with why.
        refuse = true;
        const failed = (await (await ask(["d@example.com"])).json()) as NewInvites;
        assert.equal(failed.invites[0]?.invite.sentBy, "link");
        assert.match(failed.invites[0]?.sendError ?? "", /\w/);
        assert.match(failed.invites[0]?.url ?? "", /#join=/);
      },
      () => ({ mail }),
    );
  } finally {
    store.close();
  }
});

test("team http: copying a pending invite's link issues a fresh token; the old one stops working (#412)", async () => {
  await withTeamGateway(async ({ base }) => {
    const mia = await owner(base);
    const bo = await member(base, mia, "Bo");
    const invites = `${base}/api/v1/team/invites`;
    const made = (await (
      await fetch(invites, post({ role: "admin", expiresInDays: 3 }, mia.headers))
    ).json()) as NewInvite;
    const link = (id: string, who: Signed) => fetch(`${invites}/${id}/link`, post({}, who.headers));
    assert.equal((await link(made.invite.id, bo)).status, 403, "like revoking: not someone else's");
    assert.equal((await link("nope", mia)).status, 404);
    const res = await link(made.invite.id, mia);
    assert.equal(res.status, 200);
    const again = (await res.json()) as NewInvite;
    assert.notEqual(again.token, made.token);
    assert.ok(again.url.includes(again.token));
    assert.equal(again.invite.id, made.invite.id);
    assert.equal(again.invite.role, "admin");
    assert.equal(again.invite.expiresAt, made.invite.expiresAt);
    const join = (token: string, name: string) =>
      fetch(`${base}/api/v1/auth/join`, post({ token, name, password: PASSWORD }));
    assert.notEqual((await join(made.token, "Old")).status, 201, "the old link no longer works");
    assert.equal((await join(again.token, "Cy")).status, 201);
    assert.equal((await link(made.invite.id, mia)).status, 404, "used");
  });
});
