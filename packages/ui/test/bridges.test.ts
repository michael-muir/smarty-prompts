// Settings › Bridges (#326): each app's token fields, the add form's checks and what it sends, status lines, the
// allow list's parsing, link lines and where a bot is bridged.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { PublicBridge } from "../../contracts/src/index.ts";
import {
  BRIDGE_APPS,
  bridgedApps,
  bridgeLine,
  bridgeProblems,
  bridgeToNew,
  emptyBridge,
  linkText,
  parseUserIds,
  recentChatLine,
  recentChatName,
  SECRET_FIELDS,
  showsBridgeShare,
  statusTone,
  TEAMS_NOTE,
} from "../src/bridges/bridge-view.ts";

const NOW = 1_000_000;

const bridge = (patch: Partial<PublicBridge> = {}): PublicBridge => ({
  id: "b1",
  ownerId: null,
  visibility: "private",
  kind: "slack",
  name: "Team",
  secretRefs: ["botToken", "appToken"],
  allow: ["U1"],
  links: [],
  createdAt: 0,
  status: { state: "connected", dropped: 0 },
  ...patch,
});

test("each app asks for its own tokens; Slack needs two, Teams an app id, secret and tenant", () => {
  assert.deepEqual(BRIDGE_APPS, ["slack", "telegram", "discord", "teams"]);
  assert.deepEqual(
    SECRET_FIELDS.slack.map((f) => f.name),
    ["botToken", "appToken"],
  );
  assert.deepEqual(
    SECRET_FIELDS.telegram.map((f) => f.name),
    ["botToken"],
  );
  assert.deepEqual(
    SECRET_FIELDS.discord.map((f) => f.name),
    ["botToken"],
  );
  assert.deepEqual(
    SECRET_FIELDS.teams.map((f) => [f.name, f.optional === true]),
    [
      ["appId", false],
      ["appPassword", false],
      ["tenantId", false],
    ],
  );
});

test("the Teams note names the Azure Bot, HTTPS and GATEWAY_PUBLIC_URL", () => {
  assert.match(TEAMS_NOTE, /Azure Bot/);
  assert.match(TEAMS_NOTE, /HTTPS/);
  assert.match(TEAMS_NOTE, /GATEWAY_PUBLIC_URL/);
});

test("the add form needs a name, the app's required tokens and at least one person", () => {
  assert.deepEqual(Object.keys(bridgeProblems(emptyBridge())).sort(), ["allow", "appToken", "botToken", "name"]);
  const teams = {
    kind: "teams" as const,
    name: "Work",
    secrets: { appId: "a", appPassword: "p", tenantId: "t" },
    allow: "6f1c",
  };
  assert.deepEqual(bridgeProblems(teams), {});
});

test("Add sends only this app's fields, trimmed, and the allow list without repeats", () => {
  const form = {
    kind: "telegram" as const,
    name: " Family ",
    // Typed while Slack was picked: not sent once the app changed.
    secrets: { botToken: " 1:abc ", appToken: "xapp-1" },
    allow: "111, 222\n111  333",
  };
  assert.deepEqual(bridgeToNew(form), {
    kind: "telegram",
    name: "Family",
    secrets: { botToken: "1:abc" },
    allow: ["111", "222", "333"],
  });
  const teams = bridgeToNew({
    kind: "teams",
    name: "W",
    secrets: { appId: "a", appPassword: "p", tenantId: " " },
    allow: "x",
  });
  assert.deepEqual(teams.secrets, { appId: "a", appPassword: "p" });
  assert.deepEqual(parseUserIds("  "), []);
});

test("the row's line: app, account, status and ignored messages", () => {
  assert.equal(
    bridgeLine(bridge({ account: "@smarty", status: { state: "connected", dropped: 3 } }), NOW),
    "Slack · @smarty · Connected · 3 messages ignored",
  );
  assert.equal(
    bridgeLine(bridge({ status: { state: "connected", dropped: 1 } }), NOW),
    "Slack · Connected · 1 message ignored",
  );
  assert.equal(
    bridgeLine(
      bridge({
        kind: "telegram",
        status: { state: "retrying", error: "The connection dropped.", retryAt: NOW + 19_200, dropped: 0 },
      }),
      NOW,
    ),
    "Telegram · The connection dropped. Trying again in 20 s",
  );
  assert.equal(
    bridgeLine(
      bridge({ kind: "teams", status: { state: "failed", error: "Teams bridges aren't available yet.", dropped: 0 } }),
      NOW,
    ),
    "Microsoft Teams · Teams bridges aren't available yet.",
  );
  assert.equal(statusTone(bridge()), "ok");
  assert.equal(statusTone(bridge({ status: { state: "failed", dropped: 0 } })), "error");
  assert.equal(statusTone(bridge({ status: { state: "retrying", dropped: 0 } })), "attention");
  assert.equal(statusTone(bridge({ status: { state: "stopped", dropped: 0 } })), undefined);
});

test("link lines name the chat and the bot", () => {
  const name = (id: string) => (id === "nova" ? "Nova" : "?");
  assert.equal(linkText({ chatId: "C1", chatName: "#general", botId: "nova" }, name), "#general (C1) → Nova");
  assert.equal(linkText({ chatId: "C1", botId: "nova" }, name), "C1 → Nova");
});

test("a recent chat shows its name, else who wrote there, and when (issue 344)", () => {
  const named = { chatId: "-100", chatName: "Design team", userName: "ana", lastSeen: NOW - 5 * 60_000 };
  assert.equal(recentChatName(named), "Design team");
  assert.equal(recentChatLine(named, NOW), "ana · 5 min ago");
  const dm = { chatId: "42", userName: "bo", lastSeen: NOW - 10_000 };
  assert.equal(recentChatName(dm), "Chat with bo");
  assert.equal(recentChatLine(dm, NOW), "just now");
  assert.equal(recentChatName({ chatId: "C9", lastSeen: NOW }), "C9");
  assert.equal(recentChatLine({ chatId: "C9", lastSeen: NOW - 2 * 3_600_000 }, NOW), "2 hours ago");
  assert.equal(recentChatLine({ chatId: "C9", lastSeen: NOW - 25 * 3_600_000 }, NOW), "1 day ago");
});

test("a bot's chat header lists each app it is bridged to once, in the apps' order", () => {
  const link = (botId: string) => ({ chatId: `c-${botId}`, botId, linkedAt: 0 });
  const list = [
    bridge({ id: "t", kind: "telegram", links: [link("nova")] }),
    bridge({ id: "s1", kind: "slack", links: [link("nova"), link("smarty")] }),
    bridge({ id: "s2", kind: "slack", links: [link("nova")] }),
    bridge({ id: "d", kind: "discord", links: [link("smarty")] }),
  ];
  assert.deepEqual(bridgedApps(list, "nova"), ["Slack", "Telegram"]);
  assert.deepEqual(bridgedApps(list, "other"), []);
});

test("the share switch shows only to the bridge's owner, on a team with someone else (issue 339)", () => {
  const at = "2026-12-01T10:00:00.000Z";
  const mia = { id: "p-mia", name: "Mia", role: "owner" as const, createdAt: at };
  const cy = { id: "p-cy", name: "Cy", role: "admin" as const, createdAt: at };
  const people = [mia, cy];
  const mine = bridge({ ownerId: "p-mia" });
  assert.equal(showsBridgeShare(mine, undefined), false);
  assert.equal(showsBridgeShare(mine, { me: null, people: [], invites: [] }), false);
  assert.equal(showsBridgeShare(mine, { me: mia, people: [mia], invites: [] }), false, "alone, nobody to share with");
  assert.equal(showsBridgeShare(mine, { me: mia, people, invites: [] }), true);
  assert.equal(showsBridgeShare(mine, { me: cy, people, invites: [] }), false, "an admin isn't the owner");
  assert.equal(showsBridgeShare(bridge({ ownerId: null }), { me: mia, people, invites: [] }), false);
});
