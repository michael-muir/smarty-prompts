// Settings › Team's rules and words (#402): who may do what, last activity, invites, and usage by person.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Account, InviteSummary, NewInvite } from "../../contracts/src/index.ts";
import {
  canChangeRole,
  canInvite,
  canRemove,
  canTransfer,
  daysLabel,
  EXPIRY_DAYS,
  emailsProblem,
  inviteLine,
  inviteLink,
  keepSecretsArg,
  lastActiveLabel,
  personUsageRows,
  rememberInvites,
  splitEmails,
} from "../src/team/team-view.ts";

const at = "2026-12-01T00:00:00.000Z";
const person = (id: string, role: Account["role"], name = id): Account => ({ id, name, role, createdAt: at });
const mia = person("mia", "owner");
const cy = person("cy", "admin");
const bo = person("bo", "member");
const settings = { invitesByAdminsOnly: true, membersEditTeamBots: false, inviteMailboxId: null };

test("team roles (#402): the owner changes roles and hands over; admins remove members; members do neither", () => {
  assert.equal(canChangeRole(mia, cy), true);
  assert.equal(canChangeRole(mia, mia), false);
  assert.equal(canChangeRole(cy, bo), false);
  assert.equal(canTransfer(mia, bo), true);
  assert.equal(canTransfer(mia, mia), false);
  assert.equal(canTransfer(cy, bo), false);
  assert.equal(canRemove(mia, cy), true);
  assert.equal(canRemove(cy, bo), true);
  assert.equal(canRemove(cy, person("cy2", "admin")), false);
  assert.equal(canRemove(cy, mia), false);
  assert.equal(canRemove(bo, person("b2", "member")), false);
  // Members invite only when the team lets them.
  assert.equal(canInvite(cy, settings), true);
  assert.equal(canInvite(bo, settings), false);
  assert.equal(canInvite(bo, { ...settings, invitesByAdminsOnly: false }), true);
  assert.equal(canInvite(bo, undefined), false);
});

test("invite addresses (#402): commas, spaces or new lines; repeats dropped; bad ones named", () => {
  assert.deepEqual(splitEmails(" ana@example.com, lou@example.com;\nANA@example.com  "), [
    "ana@example.com",
    "lou@example.com",
  ]);
  assert.deepEqual(splitEmails(" , "), []);
  assert.equal(emailsProblem(["ana@example.com"]), undefined);
  assert.match(emailsProblem(["ana@example.com", "lou"]) ?? "", /^lou isn't an email address/);
  assert.match(emailsProblem(Array.from({ length: 21 }, (_, i) => `p${i}@example.com`)) ?? "", /at most 20/);
});

test("invite expiry (#402): 1 to 30 days, 7 among them", () => {
  assert.ok(EXPIRY_DAYS.every((d) => d >= 1 && d <= 30));
  assert.ok(EXPIRY_DAYS.includes(7));
  assert.equal(daysLabel(1), "1 day");
  assert.equal(daysLabel(7), "7 days");
});

test("last active (#402): now, minutes, hours, yesterday, a date, or not seen", () => {
  const now = Date.parse("2026-12-10T12:00:00.000Z");
  const ago = (ms: number) => new Date(now - ms).toISOString();
  assert.equal(lastActiveLabel(undefined, now), "Not seen yet");
  assert.equal(lastActiveLabel(ago(30_000), now), "Active now");
  assert.equal(lastActiveLabel(ago(5 * 60_000), now), "Active 5 min ago");
  assert.equal(lastActiveLabel(ago(3 * 3_600_000), now), "Active 3 h ago");
  assert.equal(lastActiveLabel(ago(30 * 3_600_000), now), "Active yesterday");
  assert.equal(lastActiveLabel("2026-12-01T12:00:00.000Z", now, "en-US"), "Active Dec 1");
});

test("invites (#402): role, how it went out and expiry in a line; links copy only where made", () => {
  const invite: InviteSummary = {
    id: "i1",
    createdAt: at,
    expiresAt: "2026-12-08T12:00:00.000Z",
    createdBy: "mia",
    role: "admin",
    email: "ana@example.com",
    sentBy: "email",
    expired: false,
  };
  assert.equal(inviteLine(invite, "en-US"), "Admin · emailed · works until Dec 8");
  assert.equal(
    inviteLine({ ...invite, role: "member", sentBy: "link", expired: true }, "en-US"),
    "Member · link · expired Dec 8",
  );
  assert.equal(inviteLink("i1"), undefined);
  const made: NewInvite = { invite, token: "t", url: "https://bots.example.com/#join=t" };
  rememberInvites([made]);
  assert.equal(inviteLink("i1"), "https://bots.example.com/#join=t");
});

test("usage by person (#402): named, You for me, someone who left otherwise", () => {
  const zero = { inputTokens: 1, outputTokens: 1, costUsd: 0, runs: 1 };
  const rows = personUsageRows(
    [
      { personId: "cy", ...zero },
      { personId: "mia", ...zero },
      { personId: "gone", ...zero },
    ],
    [mia, person("cy", "admin", "Cy Twombly")],
    "mia",
  );
  assert.deepEqual(
    rows.map((r) => [r.name, r.me, r.avatar]),
    [
      ["Cy Twombly", false, "Cy Twombly"],
      ["You", true, "mia"],
      ["Someone who left", false, "?"],
    ],
  );
});

test("Add to team sends true when every secret is kept, else the names kept (#412)", () => {
  const names = ["API_KEY", "DB_URL"];
  assert.equal(keepSecretsArg(2, names, true, new Set(names)), true);
  assert.deepEqual(keepSecretsArg(2, names, true, new Set(["DB_URL"])), ["DB_URL"]);
  assert.deepEqual(keepSecretsArg(2, names, true, new Set()), []);
  // Names unknown: the keep-all or keep-none choice.
  assert.equal(keepSecretsArg(2, [], false, new Set()), false);
  assert.equal(keepSecretsArg(0, [], false, new Set()), true);
});
