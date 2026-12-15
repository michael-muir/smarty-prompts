// Settings › Bridges (#326): each app's token fields, the add form's checks and what it sends, status lines, the
// allow list's parsing, link lines and where a bot is bridged.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { BridgeApp, BridgeLink, PublicBridge } from "../../contracts/src/index.ts";
import {
  APP_NOTES,
  BRIDGE_APPS,
  bridgedApps,
  bridgeLine,
  bridgeProblems,
  bridgeToNew,
  ENCRYPTED_CHAT,
  emailAddress,
  emailLinks,
  emailLinkText,
  emptyBridge,
  fieldsFor,
  IGNORED_REASONS,
  ignoredLine,
  linkText,
  newVerifyToken,
  offeredApps,
  parseUserIds,
  recentChatLine,
  recentChatName,
  SECRET_FIELDS,
  SIGNAL_LINK_STEPS,
  showsBridgeShare,
  signalConfig,
  statusTone,
  TEAMS_NOTE,
  USER_ID_HINT,
  VERIFY_TOKEN,
  visibleLinks,
  WEBHOOK_HINT,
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

const APPS: BridgeApp[] = [
  { kind: "slack", fields: [{ name: "botToken", label: "botToken", secret: true, required: true }], webhook: false },
  {
    kind: "whatsapp",
    webhook: true,
    fields: [
      { name: "phoneNumberId", label: "Phone number ID", secret: false, required: true },
      { name: "accessToken", label: "Access token", secret: true, required: true },
      { name: "appSecret", label: "App secret", secret: true, required: true },
      { name: VERIFY_TOKEN, label: "Verify token", secret: true, required: true },
      { name: "template", label: "Template name", secret: false, required: false, hint: "Approved in Meta." },
      { name: "language", label: "Template language", secret: false, required: false, default: "en_US" },
    ],
  },
  {
    kind: "matrix",
    webhook: false,
    fields: [
      { name: "homeserver", label: "Homeserver URL", secret: false, required: true },
      { name: "accessToken", label: "Access token", secret: true, required: true },
    ],
  },
  {
    kind: "signal",
    webhook: false,
    fields: [
      { name: "serverUrl", label: "Server URL", secret: false, required: true, default: "http://signal-cli:8080" },
      { name: "number", label: "Phone number", secret: false, required: true },
    ],
  },
];

test("fields come from the gateway for the new apps; the Phase 10 apps keep their own (#357)", () => {
  assert.deepEqual(
    fieldsFor("matrix", APPS).map((f) => [f.name, f.secret, f.required]),
    [
      ["homeserver", false, true],
      ["accessToken", true, true],
    ],
  );
  // Slack's hand-written labels win over the gateway's bare secret names.
  assert.equal(fieldsFor("slack", APPS)[0]?.label, "Bot token");
  assert.equal(fieldsFor("slack", APPS).length, 2);
  // An app the gateway didn't list has no fields.
  assert.deepEqual(fieldsFor("signal", undefined), []);
  const wa = fieldsFor("whatsapp", APPS);
  assert.equal(wa.find((f) => f.name === "template")?.hint, "Approved in Meta.");
  assert.equal(wa.find((f) => f.name === "language")?.placeholder, "en_US");
});

test("secret fields are masked, plain ones shown; the verify token is shown to copy (#357)", () => {
  const masked = Object.fromEntries(fieldsFor("whatsapp", APPS).map((f) => [f.name, f.masked]));
  assert.deepEqual(masked, {
    phoneNumberId: false,
    accessToken: true,
    appSecret: true,
    [VERIFY_TOKEN]: false,
    template: false,
    language: false,
  });
  // Teams' IDs are secrets the adapter asks for, shown as typed.
  assert.deepEqual(
    fieldsFor("teams", undefined).map((f) => [f.secret, f.masked]),
    [
      [true, false],
      [true, true],
      [true, false],
    ],
  );
});

test("a verify token is 32 fresh hex characters", () => {
  const a = newVerifyToken();
  assert.match(a, /^[0-9a-f]{32}$/);
  assert.notEqual(a, newVerifyToken());
});

test("Add sends secrets as secrets and plain settings as config; defaults are left to the gateway (#357)", () => {
  const fields = fieldsFor("whatsapp", APPS);
  const form = {
    kind: "whatsapp" as const,
    name: "Shop",
    secrets: {
      phoneNumberId: " 1055 ",
      accessToken: "EAAG",
      appSecret: "s3",
      [VERIFY_TOKEN]: "abc",
      template: "",
      language: "",
    },
    allow: "+447700900123",
  };
  assert.deepEqual(bridgeProblems(form, fields), {});
  assert.deepEqual(bridgeToNew(form, fields), {
    kind: "whatsapp",
    name: "Shop",
    secrets: { accessToken: "EAAG", appSecret: "s3", [VERIFY_TOKEN]: "abc" },
    config: { phoneNumberId: "1055" },
    allow: ["+447700900123"],
  });
  const missing = bridgeProblems({ ...form, secrets: {} }, fields);
  assert.equal(missing.phoneNumberId, "Fill in the phone number id.");
  assert.equal(missing.accessToken, "Paste the access token.");
  assert.equal(missing.language, undefined, "a field with a default needn't be filled");
  // Signal's link step gets the plain settings typed so far, with defaults.
  const signal = { kind: "signal" as const, name: "S", secrets: { number: " +447700900123 " }, allow: "" };
  assert.deepEqual(signalConfig(signal, fieldsFor("signal", APPS)), {
    serverUrl: "http://signal-cli:8080",
    number: "+447700900123",
  });
  // Apps without plain settings send no config, as before.
  assert.equal(
    bridgeToNew({ kind: "telegram", name: "T", secrets: { botToken: "1:a" }, allow: "1" }).config,
    undefined,
  );
});

test("apps the gateway can't serve are offered but disabled with its reason; an old gateway offers the four", () => {
  assert.deepEqual(
    offeredApps(undefined),
    BRIDGE_APPS.map((kind) => ({ kind })),
  );
  const reason = "WhatsApp needs this gateway reachable over HTTPS: set GATEWAY_PUBLIC_URL to an https:// address.";
  const apps = APPS.map((a) => (a.kind === "whatsapp" ? { ...a, unavailable: reason } : a));
  assert.deepEqual(offeredApps(apps), [
    { kind: "slack" },
    { kind: "whatsapp", unavailable: reason },
    { kind: "matrix" },
    { kind: "signal" },
  ]);
});

test("the new apps' notes say their limits in plain words (FR-MSG2-8)", () => {
  assert.match(APP_NOTES.whatsapp ?? "", /24 hours/);
  assert.match(APP_NOTES.whatsapp ?? "", /template/);
  assert.match(APP_NOTES.whatsapp ?? "", /verify token/);
  assert.match(APP_NOTES.matrix ?? "", /unencrypted rooms only/i);
  assert.match(APP_NOTES.signal ?? "", /no official bot API/);
  assert.match(SIGNAL_LINK_STEPS, /Linked devices/);
  assert.match(WEBHOOK_HINT.whatsapp ?? "", /messages/);
  assert.match(USER_ID_HINT.whatsapp, /country code/);
  assert.match(USER_ID_HINT.matrix, /@ada:matrix\.org/);
  assert.match(USER_ID_HINT.signal, /country code/);
});

test("a bot bridged on a newer app lists it too", () => {
  const list = [bridge({ kind: "matrix", links: [{ chatId: "!r:m", botId: "nova", linkedAt: 0 }] })];
  assert.deepEqual(bridgedApps(list, "nova"), ["Matrix"]);
  assert.equal(ENCRYPTED_CHAT, "Encrypted: not supported");
});

test("the email address is the mailbox's with the alias as a plus tag (#387)", () => {
  assert.equal(emailAddress("Sam@Example.com"), "sam@example.com");
  assert.equal(emailAddress("sam@example.com", " +Research "), "sam+research@example.com");
  assert.equal(emailAddress("sam@example.com", ""), "sam@example.com");
});

test("the email note and hint: addresses and @domains, unread mail, Outlook needs its own mailbox (#387)", () => {
  assert.match(USER_ID_HINT.email, /ada@example\.com/);
  assert.match(USER_ID_HINT.email, /@example\.com/);
  assert.match(APP_NOTES.email ?? "", /unread/);
  assert.match(APP_NOTES.email ?? "", /Outlook can't reply from a plus alias/);
  const apps: BridgeApp[] = [
    {
      kind: "email",
      webhook: false,
      fields: [
        { name: "mailboxId", label: "Mailbox", secret: false, required: true },
        { name: "alias", label: "Alias", secret: false, required: false },
      ],
    },
  ];
  const fields = fieldsFor("email", apps);
  const form = { ...emptyBridge(), kind: "email" as const, name: "Research", allow: "@example.com" };
  assert.deepEqual(Object.keys(bridgeProblems(form, fields)), ["mailboxId"]);
  assert.deepEqual(bridgeToNew({ ...form, secrets: { mailboxId: "mb-1", alias: "research" } }, fields), {
    kind: "email",
    name: "Research",
    secrets: {},
    config: { mailboxId: "mb-1", alias: "research" },
    allow: ["@example.com"],
  });
});

test("email bridges show the * link only, with a count of threads (#387)", () => {
  const links = [
    { chatId: "*", botId: "nova", linkedAt: 0 },
    { chatId: "<a@x>", botId: "nova", threadId: "e1", linkedAt: 0 },
    { chatId: "<b@x>", botId: "nova", threadId: "e2", linkedAt: 0 },
  ];
  const email = bridge({ kind: "email", links });
  assert.deepEqual(
    visibleLinks(email).map((l) => l.chatId),
    ["*"],
  );
  assert.equal(emailLinks(email).threads, 2);
  assert.equal(
    emailLinkText(email, () => "Nova"),
    "All email to this address → Nova · 2 email threads",
  );
  assert.equal(
    emailLinkText(bridge({ kind: "email", links: [links[0] as BridgeLink] }), () => "Nova"),
    "All email to this address → Nova",
  );
  assert.equal(
    emailLinkText(bridge({ kind: "email", links: [] }), () => "Nova"),
    undefined,
    "not linked yet",
  );
  assert.equal(emailLinks(bridge({ kind: "email", links: [] })).any, undefined);
  // Other apps list every link, threads included.
  assert.equal(visibleLinks(bridge({ links })).length, 3);
});

test("ignored email reads as who, what and why (#387)", () => {
  assert.equal(
    ignoredLine({ from: "x@spam.example", subject: "Hi", at: NOW - 5 * 60_000, reason: "not-allowed" }, NOW),
    "Not on the allow list · 5 min ago",
  );
  assert.match(IGNORED_REASONS["failed-auth"], /SPF, DKIM or DMARC/);
  assert.match(IGNORED_REASONS["auto-reply"], /automatic reply/);
  assert.match(IGNORED_REASONS["too-many"], /Too many/);
});
