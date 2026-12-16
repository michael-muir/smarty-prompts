// Teams (#283): roles, invite links, who may invite, remove and change roles, and local mode left as it was.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { AuthStore, INVITE_MS } from "../src/auth/store.ts";
import { member, owner, PASSWORD, post, withTeamGateway } from "./team-helpers.ts";

test("team store: the first account is the owner; invites are single use, hashed, revocable and expire in 7 days", () => {
  let now = 1_000_000;
  const auth = new AuthStore(":memory:", () => now);
  try {
    const mia = auth.createAccount("Mia", "h");
    assert.equal(mia.role, "owner");
    const { invite, token } = auth.newInvite(mia.id);
    assert.equal(Date.parse(invite.expiresAt) - Date.parse(invite.createdAt), INVITE_MS);
    assert.equal(auth.inviteOpen(token), true);
    const bo = auth.joinWithInvite(token, "Bo", "h");
    assert.equal(bo.role, "member");
    assert.throws(() => auth.joinWithInvite(token, "Cy", "h"), /doesn't work/);
    const second = auth.newInvite(mia.id);
    assert.equal(auth.revokeInvite(second.invite.id), true);
    assert.throws(() => auth.joinWithInvite(second.token, "Cy", "h"), /doesn't work/);
    const third = auth.newInvite(mia.id);
    now += INVITE_MS;
    assert.equal(auth.inviteOpen(third.token), false);
    assert.throws(() => auth.joinWithInvite(third.token, "Cy", "h"), /doesn't work/);
    // An expired invite is listed as expired (#398) until it's 30 days past, then it drops off.
    assert.deepEqual(
      auth.invites().map((i) => [i.id, i.expired]),
      [[third.invite.id, true]],
    );
    now += 30 * 24 * 60 * 60 * 1000;
    assert.deepEqual(auth.invites(), []);
  } finally {
    auth.close();
  }
});

test("team store: tokens are kept only as hashes", () => {
  const dir = mkdtempSync(join(tmpdir(), "smarty-team-db-"));
  const file = join(dir, "gateway.db");
  try {
    const auth = new AuthStore(file);
    const mia = auth.createAccount("Mia", "h");
    const { token } = auth.newInvite(mia.id);
    auth.close();
    const db = new DatabaseSync(file);
    const rows = JSON.stringify(db.prepare("SELECT * FROM invites").all());
    db.close();
    assert.ok(!rows.includes(token));
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("team store: an existing gateway.db migrates with its account as the owner", () => {
  const dir = mkdtempSync(join(tmpdir(), "smarty-team-db-"));
  const file = join(dir, "gateway.db");
  try {
    // A schema-2 database, as #177 left it.
    const old = new DatabaseSync(file);
    old.exec(`CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE devices (id TEXT PRIMARY KEY, account_id TEXT, label TEXT NOT NULL, platform TEXT NOT NULL,
      created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL);
      CREATE TABLE sessions (id TEXT PRIMARY KEY, account_id TEXT, token_hash TEXT NOT NULL UNIQUE, kind TEXT NOT NULL,
      device_id TEXT, created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, expires_at INTEGER);
      CREATE TABLE pairing_codes (code_hash TEXT PRIMARY KEY, account_id TEXT, created_by_session TEXT,
      expires_at INTEGER NOT NULL, used_at INTEGER);
      CREATE TABLE push_registrations (device_id TEXT PRIMARY KEY, kind TEXT NOT NULL, target TEXT NOT NULL,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      INSERT INTO accounts VALUES ('a1', 'Mia', 'mia', 'h', 1);
      PRAGMA user_version = 2;`);
    old.close();
    const auth = new AuthStore(file);
    try {
      assert.equal(auth.account("a1")?.role, "owner");
      assert.equal(auth.ownerId(), "a1");
    } finally {
      auth.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("team http: an invite link signs a person up once; a bad token is refused and rate-limited", async () => {
  await withTeamGateway(async ({ base }) => {
    const mia = await owner(base);
    const inv = (await (
      await fetch(`${base}/api/v1/team/invites`, { method: "POST", headers: mia.headers })
    ).json()) as {
      token: string;
      url: string;
    };
    assert.match(inv.url, /\/#join=[A-Za-z0-9_-]{43}$/);
    assert.deepEqual(await (await fetch(`${base}/api/v1/auth/invite`, post({ token: inv.token }))).json(), {
      open: true,
    });
    const joined = await fetch(`${base}/api/v1/auth/join`, post({ token: inv.token, name: "Bo", password: PASSWORD }));
    assert.equal(joined.status, 201);
    assert.match(joined.headers.get("set-cookie") ?? "", /HttpOnly/);
    const again = await fetch(`${base}/api/v1/auth/join`, post({ token: inv.token, name: "Cy", password: PASSWORD }));
    assert.equal(again.status, 400);
    let last = 0;
    for (let i = 0; i < 8; i++) {
      last = (await fetch(`${base}/api/v1/auth/invite`, post({ token: `guess-${i}` }))).status;
    }
    assert.equal(last, 429);
  });
});

test("team http: owners and admins invite and remove; only the owner changes roles; the owner stays", async () => {
  await withTeamGateway(async ({ base }) => {
    const mia = await owner(base);
    const bo = await member(base, mia, "Bo");
    const cy = await member(base, mia, "Cy");
    // A member can see the people but can't invite, remove or change roles.
    const team = (await (await fetch(`${base}/api/v1/team`, { headers: bo.headers })).json()) as {
      people: { name: string; role: string }[];
      invites: unknown[];
    };
    assert.deepEqual(
      team.people.map((p) => [p.name, p.role]),
      [
        ["Mia", "owner"],
        ["Bo", "member"],
        ["Cy", "member"],
      ],
    );
    assert.equal((await fetch(`${base}/api/v1/team/invites`, { method: "POST", headers: bo.headers })).status, 403);
    const delCy = { method: "DELETE", headers: bo.headers };
    assert.equal((await fetch(`${base}/api/v1/team/people/${cy.id}`, delCy)).status, 403);
    const toAdmin = (h: Record<string, string>) => ({
      method: "PUT",
      headers: h,
      body: JSON.stringify({ role: "admin" }),
    });
    assert.equal((await fetch(`${base}/api/v1/team/people/${bo.id}/role`, toAdmin(bo.headers))).status, 403);
    // The owner makes Bo an admin; an admin invites and removes members but can't change roles.
    assert.equal((await fetch(`${base}/api/v1/team/people/${bo.id}/role`, toAdmin(mia.headers))).status, 200);
    assert.equal((await fetch(`${base}/api/v1/team/people/${cy.id}/role`, toAdmin(bo.headers))).status, 403);
    const dan = await member(base, bo, "Dan");
    assert.equal(
      (await fetch(`${base}/api/v1/team/people/${dan.id}`, { method: "DELETE", headers: bo.headers })).status,
      204,
    );
    // Nobody removes the owner or takes the owner's role.
    assert.equal(
      (await fetch(`${base}/api/v1/team/people/${mia.id}`, { method: "DELETE", headers: bo.headers })).status,
      400,
    );
    assert.equal(
      (await fetch(`${base}/api/v1/team/people/${mia.id}`, { method: "DELETE", headers: mia.headers })).status,
      400,
    );
    const toOwner = { method: "PUT", headers: mia.headers, body: JSON.stringify({ role: "owner" }) };
    assert.equal((await fetch(`${base}/api/v1/team/people/${cy.id}/role`, toOwner)).status, 400);
    // Invites can be revoked.
    const inv = (await (
      await fetch(`${base}/api/v1/team/invites`, { method: "POST", headers: bo.headers })
    ).json()) as {
      invite: { id: string };
    };
    const del = await fetch(`${base}/api/v1/team/invites/${inv.invite.id}`, { method: "DELETE", headers: bo.headers });
    assert.equal(del.status, 204);
  });
});

test("team http: removing a person ends their sessions and device tokens at once", async () => {
  await withTeamGateway(async ({ base }) => {
    const mia = await owner(base);
    const bo = await member(base, mia, "Bo");
    assert.equal((await fetch(`${base}/api/v1/bots`, { headers: bo.headers })).status, 200);
    const share = { method: "PUT", headers: mia.headers, body: JSON.stringify({ visibility: "team" }) };
    assert.equal((await fetch(`${base}/api/v1/bots/nova/sharing`, share)).status, 200);
    const stream = await fetch(`${base}/api/v1/bots/nova/events`, { headers: bo.headers });
    assert.equal(stream.status, 200);
    const reader = stream.body?.getReader();
    assert.ok(reader);
    assert.equal(
      (await fetch(`${base}/api/v1/team/people/${bo.id}`, { method: "DELETE", headers: mia.headers })).status,
      204,
    );
    assert.equal((await fetch(`${base}/api/v1/bots`, { headers: bo.headers })).status, 401);
    // The open stream is closed by the gateway.
    const ended = await (async () => {
      try {
        for (;;) if ((await reader.read()).done) return true;
      } catch {
        return true;
      }
    })();
    assert.equal(ended, true);
  });
});

test("team http: a person sees and removes only their own devices", async () => {
  await withTeamGateway(async ({ base }) => {
    const mia = await owner(base);
    const bo = await member(base, mia, "Bo");
    const mine = (await (await fetch(`${base}/api/v1/devices`, { headers: bo.headers })).json()) as { id: string }[];
    assert.equal(mine.length, 1);
    const miaDevices = (await (await fetch(`${base}/api/v1/devices`, { headers: mia.headers })).json()) as {
      id: string;
    }[];
    assert.equal(miaDevices.length, 1);
    const other = miaDevices[0]?.id ?? "";
    assert.equal(
      (await fetch(`${base}/api/v1/devices/${other}`, { method: "DELETE", headers: bo.headers })).status,
      404,
    );
  });
});

test("team http: local mode (no accounts) is unchanged and has the owner's rights", async () => {
  await withTeamGateway(async ({ base }) => {
    assert.equal((await fetch(`${base}/api/v1/bots`)).status, 200);
    const team = (await (await fetch(`${base}/api/v1/team`)).json()) as { people: unknown[] };
    assert.deepEqual(team.people, []);
  });
});
