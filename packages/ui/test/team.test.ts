// The team in the UI (#286): invite links, who counts as a team, and people's initials.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Account, TeamView } from "../../contracts/src/index.ts";
import { inviteTokenIn, parseInviteLink } from "../../contracts/src/invite.ts";
import { secretsLabel, secretsNote, shareConfirmText } from "../src/team/share-warning.ts";
import { initials, isTeam, personOf } from "../src/team/team-state.ts";

test("share warning (#308): names how many secrets a bot holds, and asks only when it holds some", () => {
  assert.equal(secretsLabel(1), "1 secret");
  assert.equal(secretsLabel(3), "3 secrets");
  assert.equal(secretsNote(undefined, false), undefined);
  assert.equal(secretsNote(0, true), undefined);
  assert.match(secretsNote(2, false) ?? "", /holds 2 secrets\. Sharing it/);
  assert.match(secretsNote(1, true) ?? "", /holds 1 secret, which the team's runs can use/);
  assert.equal(shareConfirmText("Nova", undefined), undefined);
  assert.match(shareConfirmText("Nova", 2) ?? "", /^Nova holds 2 secrets .*use them\. The secrets stay with the bot/);
  assert.match(shareConfirmText("Nova", 1) ?? "", /use it\./);
});

const TOKEN = "a".repeat(40) + "_-Z";

test("invite links: the gateway's address and the token, from the link a person was sent", () => {
  assert.deepEqual(parseInviteLink(`https://bots.example.com/#join=${TOKEN}`), {
    url: "https://bots.example.com",
    token: TOKEN,
  });
  assert.deepEqual(parseInviteLink(` http://192.168.1.5:8787/bots/#join=${TOKEN} `), {
    url: "http://192.168.1.5:8787/bots",
    token: TOKEN,
  });
  // Not invite links: no token, a short one, another scheme, plain text.
  assert.equal(parseInviteLink("https://bots.example.com/"), undefined);
  assert.equal(parseInviteLink("https://bots.example.com/#join=short"), undefined);
  assert.equal(parseInviteLink(`smartyprompts://pair?code=X#join=${TOKEN}`), undefined);
  assert.equal(parseInviteLink("hello"), undefined);
  assert.equal(inviteTokenIn(`#join=${TOKEN}`), TOKEN);
  assert.equal(inviteTokenIn("#something"), undefined);
});

const person = (id: string, name: string, role: Account["role"] = "member"): Account => ({
  id,
  name,
  role,
  createdAt: "2026-12-01T00:00:00.000Z",
});

test("team: names show only with more than one person; initials for avatars", () => {
  const solo: TeamView = { me: person("m", "Mia", "owner"), people: [person("m", "Mia", "owner")], invites: [] };
  assert.equal(isTeam(solo), false);
  assert.equal(isTeam({ me: null, people: [], invites: [] }), false);
  const two: TeamView = { ...solo, people: [...solo.people, person("b", "Bo Diddley")] };
  assert.equal(isTeam(two), true);
  assert.equal(personOf(two, "b")?.name, "Bo Diddley");
  assert.equal(personOf(two, "gone"), undefined);
  assert.equal(initials("Bo Diddley"), "BD");
  assert.equal(initials("mia"), "MI");
  assert.equal(initials("  "), "?");
});
