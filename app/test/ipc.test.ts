// IPC contract tests: main refuses unknown calls and arguments of the wrong shape or number.
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkCall, checkStreamOpen } from "../src/shared/ipc.ts";

test("model roles (#165): the account's and a bot's roles are checked for shape", () => {
  const ok = (name: string, args: unknown[]) => assert.equal(typeof checkCall(name, args), "object", name);
  const bad = (name: string, args: unknown[]) => assert.equal(typeof checkCall(name, args), "string", name);
  const roles = {
    main: [{ provider: "openai", model: "gpt-5.4", thinking: "low" }],
    approval: { provider: "ollama", model: "" },
  };
  ok("modelRoles", []);
  ok("setModelRoles", [{ roles, approvals: "automatic" }]);
  ok("setModelRoles", [{ roles: null }]);
  ok("updateBot", ["nova", { roles, approvals: "ask" }]);
  ok("updateBot", ["nova", { roles: null, approvals: null }]);
  bad("setModelRoles", [{ approvals: "always" }]);
  bad("setModelRoles", [{ roles: { main: [{ provider: "gpt", model: "x" }] } }]);
  bad("setModelRoles", [{ roles: { main: [{ provider: "openai", model: "x", thinking: "max" }] } }]);
  bad("setModelRoles", [{ roles: { extra: [] } }]);
  bad("updateBot", ["nova", { approvals: "sometimes" }]);
});

test("ipc: gateway settings (#373) are checked for shape", () => {
  const ok = (name: string, args: unknown[]) => assert.equal(typeof checkCall(name, args), "object", name);
  const bad = (name: string, args: unknown[]) => assert.equal(typeof checkCall(name, args), "string", name);
  ok("gatewaySettings", []);
  ok("setGatewaySettings", [{ resumeAfterRestart: false }]);
  ok("setGatewaySettings", [{}]);
  bad("gatewaySettings", ["x"]);
  bad("setGatewaySettings", [{ resumeAfterRestart: "no" }]);
  bad("setGatewaySettings", [{ other: true }]);
  bad("setGatewaySettings", [null]);
  bad("setGatewaySettings", []);
});

test("integrations (#171-#173): apps, keys and per-bot access are checked for shape", () => {
  const ok = (name: string, args: unknown[]) => assert.equal(typeof checkCall(name, args), "object", name);
  const bad = (name: string, args: unknown[]) => assert.equal(typeof checkCall(name, args), "string", name);
  const api = { provider: "openapi", url: "https://a.example/openapi.json", auth: { scheme: "header", name: "X-Key" } };
  ok("connectIntegration", [api, "Billing"]);
  ok("connectIntegration", [{ provider: "composio", appId: "github" }, "GitHub (work)"]);
  bad("connectIntegration", [{ ...api, url: "file:///etc/passwd" }, "x"]);
  bad("connectIntegration", [{ ...api, auth: { scheme: "cookie" } }, "x"]);
  bad("connectIntegration", [{ provider: "composio", appId: "../x" }, "x"]);
  bad("connectIntegration", [api, " "]);
  ok("setIntegrationBots", ["openapi", "s1", null]);
  ok("setIntegrationBots", ["composio", "c1", ["nova"]]);
  bad("setIntegrationBots", ["ftp", "s1", null]);
  ok("setIntegrationShared", ["google", "g1", true]);
  bad("setIntegrationShared", ["composio", "c1", "yes"]);
  ok("setComposioKey", ["ck_1"]);
  bad("setComposioKey", [""]);
  ok("setPipedreamKeys", [{ clientId: "a", clientSecret: "b", projectId: "proj_1", environment: "production" }]);
  bad("setPipedreamKeys", [{ clientId: "a", clientSecret: "b", projectId: "proj_1", environment: "staging" }]);
  ok("removeIntegrationKey", ["pipedream"]);
  bad("removeIntegrationKey", ["github"]);
  ok("integrationCatalog", ["slack"]);
});

test("mailboxes and email triggers (#280-#282) are checked for shape", () => {
  const ok = (name: string, args: unknown[]) => assert.equal(typeof checkCall(name, args), "object", name);
  const bad = (name: string, args: unknown[]) => assert.equal(typeof checkCall(name, args), "string", name);
  const imap = { kind: "imap", address: "sam@example.com", host: "imap.example.com", port: 993, password: "pw" };
  ok("listMailboxes", []);
  ok("addMailbox", [imap]);
  ok("addMailbox", [{ ...imap, username: "sam" }]);
  ok("addMailbox", [{ kind: "gmail", connectorId: "c1" }]);
  bad("addMailbox", [{ ...imap, port: 0 }]);
  bad("addMailbox", [{ ...imap, tls: false }]);
  bad("addMailbox", [{ kind: "pop3", connectorId: "c1" }]);
  bad("addMailbox", [{ kind: "outlook", connectorId: "c1", password: "x" }]);
  ok("checkMailbox", ["m1"]);
  ok("removeMailbox", ["m1"]);
  ok("addMailbox", [{ ...imap, smtpHost: "smtp.example.com", smtpPort: 587 }]);
  bad("addMailbox", [{ ...imap, smtpPort: 0 }]);
  ok("setMailboxSmtp", ["m1", { smtpHost: "smtp.example.com", smtpPort: 465 }]);
  ok("setMailboxSmtp", ["m1", { smtpHost: "" }]);
  bad("setMailboxSmtp", ["m1", { smtpHost: "smtp.example.com", smtpPort: "465" }]);
  bad("setMailboxSmtp", ["m1", { smtpHost: "x", password: "p" }]);
  bad("removeMailbox", [""]);
  const email = { mailboxId: "m1", from: ["@example.com"], subjectContains: "invoice", saveAttachments: true };
  ok("createRoutine", ["nova", { name: "A", prompt: "B", email }]);
  bad("createRoutine", ["nova", { name: "A", prompt: "B", email: { ...email, from: "a@b.co" } }]);
  bad("createRoutine", ["nova", { name: "A", prompt: "B", email: { ...email, extra: 1 } }]);
  ok("updateRoutine", ["nova", "r1", { email: null }]);
  ok("updateRoutine", ["nova", "r1", { email }]);
  bad("updateRoutine", ["nova", "r1", { email: "yes" }]);
});

test("bridges (#318, #326) are checked for shape", () => {
  const ok = (name: string, args: unknown[]) => assert.equal(typeof checkCall(name, args), "object", name);
  const bad = (name: string, args: unknown[]) => assert.equal(typeof checkCall(name, args), "string", name);
  const slack = { kind: "slack", name: "Team", secrets: { botToken: "xoxb-1", appToken: "xapp-1" }, allow: ["U1"] };
  ok("listBridges", []);
  ok("addBridge", [slack]);
  ok("addBridge", [{ kind: "telegram", name: "TG", secrets: { botToken: "1:a" } }]);
  bad("addBridge", [{ ...slack, kind: "irc" }]);
  bad("addBridge", [{ ...slack, secrets: { botToken: 1 } }]);
  bad("addBridge", [{ ...slack, allow: "U1" }]);
  bad("addBridge", [{ ...slack, extra: true }]);
  ok("updateBridge", ["b1", { allow: ["U1", "U2"] }]);
  ok("updateBridge", ["b1", { name: "New" }]);
  bad("updateBridge", ["b1", { visibility: "team" }]);
  ok("setBridgeShared", ["b1", true]);
  bad("setBridgeShared", ["b1", "team"]);
  bad("setBridgeShared", ["b1"]);
  ok("checkBridge", ["b1"]);
  ok("removeBridge", ["b1"]);
  bad("removeBridge", [""]);
  ok("linkBridgeChat", ["b1", "C1", { botId: "nova", chatName: "#general" }]);
  bad("linkBridgeChat", ["b1", "C1", { botId: "" }]);
  bad("linkBridgeChat", ["b1", "", { botId: "nova" }]);
  ok("unlinkBridgeChat", ["b1", "C1"]);
  // #357: the apps' fields, and Signal's link QR code from the settings being added.
  ok("listBridgeApps", []);
  bad("listBridgeApps", ["x"]);
  ok("linkSignal", [{ serverUrl: "http://signal-cli:8080", number: "+447700900123" }]);
  bad("linkSignal", [{ serverUrl: 8080 }]);
  bad("linkSignal", []);
});

test("known calls with the right arguments pass, paired with their name", () => {
  assert.deepEqual(checkCall("listBots", []), { name: "listBots", args: [] });
  assert.deepEqual(checkCall("sendMessage", ["nova", "hi"]), { name: "sendMessage", args: ["nova", "hi"] });
  assert.deepEqual(checkCall("updateBot", ["nova", { provider: "ollama", model: "qwen" }]), {
    name: "updateBot",
    args: ["nova", { provider: "ollama", model: "qwen" }],
  });
  assert.equal(typeof checkCall("answerApproval", ["nova", "e1", { allow: false, reason: "no" }]), "object");
  assert.equal(typeof checkCall("testProvider", ["gemini"]), "object");
  assert.equal(typeof checkCall("testProvider", ["ollama", "http://box:11434"]), "object");
  assert.equal(typeof checkCall("transcript", ["nova", -1]), "object");
});

test("unknown names, including inherited object keys, are refused", () => {
  assert.match(String(checkCall("deleteEverything", [])), /Unknown call/);
  assert.match(String(checkCall("toString", [])), /Unknown call/);
  assert.match(String(checkCall("__proto__", [])), /Unknown call/);
  assert.match(String(checkCall(42, [])), /Unknown call/);
});

test("wrong argument types or counts are refused", () => {
  const refused = (name: string, args: unknown) => assert.match(String(checkCall(name, args)), /Bad arguments/);
  refused("listBots", ["extra"]);
  refused("listBots", "not an array");
  refused("sendMessage", ["nova"]);
  refused("sendMessage", ["nova", "   "]);
  refused("sendMessage", ["", "hi"]);
  assert.deepEqual(checkCall("sendMessage", ["nova", "hi", "n-1"]), {
    name: "sendMessage",
    args: ["nova", "hi", "n-1"],
  });
  refused("sendMessage", ["nova", "hi", ""]);
  refused("sendMessage", ["nova", "hi", "x".repeat(101)]);
  assert.deepEqual(checkCall("sendMessage", ["nova", "hi", "n-1", "root-1"]), {
    name: "sendMessage",
    args: ["nova", "hi", "n-1", "root-1"],
  });
  refused("sendMessage", ["nova", "hi", "n-1", ""]);
  refused("sendMessage", ["nova", "hi", "n-1", 7]);
  refused("sendMessage", ["nova", "hi", "n-1", "root-1", "extra"]);
  assert.deepEqual(checkCall("startFresh", ["nova"]), { name: "startFresh", args: ["nova"] });
  refused("startFresh", []);
  refused("startFresh", ["nova", "extra"]);
  assert.deepEqual(checkCall("rollBack", ["nova", "e-1"]), { name: "rollBack", args: ["nova", "e-1"] });
  refused("rollBack", ["nova"]);
  assert.deepEqual(checkCall("react", ["nova", "e-1", "👍", true]), {
    name: "react",
    args: ["nova", "e-1", "👍", true],
  });
  refused("react", ["nova", "e-1", "👍"]);
  refused("react", ["nova", "e-1", "👍", "yes"]);
  refused("react", ["nova", "e-1", "x".repeat(17), true]);
  assert.deepEqual(checkCall("rate", ["nova", "e-1", null]), { name: "rate", args: ["nova", "e-1", null] });
  assert.deepEqual(checkCall("rate", ["nova", "e-1", "down"]), { name: "rate", args: ["nova", "e-1", "down"] });
  refused("rate", ["nova", "e-1", "meh"]);
  refused("rate", ["nova", "e-1"]);
  assert.deepEqual(checkCall("sendMessage", ["nova", "hi", "n-1", undefined, ["widget", "form"]]), {
    name: "sendMessage",
    args: ["nova", "hi", "n-1", undefined, ["widget", "form"]],
  });
  refused("sendMessage", ["nova", "hi", "n-1", undefined, ["poll"]]);
  refused("sendMessage", ["nova", "hi", "n-1", undefined, "widget"]);
  const widget = { kind: "widget", value: "M" };
  const form = { kind: "form", values: { name: "Ada", news: true } };
  assert.deepEqual(checkCall("answerCard", ["nova", "c-1", widget]), {
    name: "answerCard",
    args: ["nova", "c-1", widget],
  });
  assert.deepEqual(checkCall("answerCard", ["nova", "c-1", form]), { name: "answerCard", args: ["nova", "c-1", form] });
  refused("answerCard", ["nova", "c-1", { kind: "poll" }]);
  refused("answerCard", ["nova", "c-1", { kind: "form", values: { a: 3 } }]);
  refused("answerCard", ["nova", "c-1", { kind: "form", values: { a: "x".repeat(10_001) } }]);
  refused("answerCard", ["nova", "c-1"]);
  assert.deepEqual(checkCall("usage", [30]), { name: "usage", args: [30] });
  refused("usage", [5]);
  refused("usage", []);
  assert.deepEqual(checkCall("resumeRun", ["nova", "r-1"]), { name: "resumeRun", args: ["nova", "r-1"] });
  assert.deepEqual(checkCall("resumeRun", ["nova", "r-1", ["widget"]]), {
    name: "resumeRun",
    args: ["nova", "r-1", ["widget"]],
  });
  refused("resumeRun", ["nova"]);
  refused("resumeRun", ["nova", "r-1", ["poll"]]);
  const secret = { kind: "secret", value: "hunter2" };
  assert.deepEqual(checkCall("answerCard", ["nova", "c-1", secret]), {
    name: "answerCard",
    args: ["nova", "c-1", secret],
  });
  const declined = { kind: "secret", declined: true };
  assert.deepEqual(checkCall("answerCard", ["nova", "c-1", declined]), {
    name: "answerCard",
    args: ["nova", "c-1", declined],
  });
  refused("answerCard", ["nova", "c-1", { kind: "secret", value: "x".repeat(10_001) }]);
  refused("answerCard", ["nova", "c-1", { kind: "secret" }]);
  refused("rollBack", ["nova", ""]);
  assert.deepEqual(checkCall("answerChoice", ["nova", "card-1", "red"]), {
    name: "answerChoice",
    args: ["nova", "card-1", "red"],
  });
  refused("answerChoice", ["nova", "card-1", 3]);
  refused("answerChoice", ["nova", "card-1", "x".repeat(1001)]);
  refused("sendMessage", ["nova", 5]);
  refused("updateBot", ["nova", { provider: "gpt" }]);
  refused("updateBot", ["nova", { sessionId: "steal" }]);
  refused("updateBot", ["nova", null]);
  refused("updateBot", ["nova", { pinned: "yes" }]);
  refused("updateBot", ["nova", { avatar: { shape: "blob", color: "red" } }]);
  refused("updateBot", ["nova", { avatar: { shape: "star", color: "red", extra: 1 } }]);
  refused("updateBot", ["nova", { main: false }]);
  assert.deepEqual(checkCall("updateBot", ["nova", { avatar: { shape: "star", color: "red" }, main: true }]), {
    name: "updateBot",
    args: ["nova", { avatar: { shape: "star", color: "red" }, main: true }],
  });
  assert.deepEqual(checkCall("createBot", [{ name: "Nova", avatar: { shape: "drop", color: "teal" } }]), {
    name: "createBot",
    args: [{ name: "Nova", avatar: { shape: "drop", color: "teal" } }],
  });
  refused("createBot", [{ name: "  " }]);
  refused("createBot", [{ name: "Nova", id: "../x" }]);
  refused("createBot", [{ name: "Nova", avatar: { shape: "circle", color: "chartreuse" } }]);
  refused("createBot", [{ name: "x".repeat(201) }]);
  refused("createBot", [{ name: "Nova" }, "extra"]);
  refused("deleteBot", []);
  refused("deleteBot", ["nova", "extra"]);
  refused("answerApproval", ["nova", "e1", { allow: "yes" }]);
  refused("answerApproval", ["nova", "e1", { allow: false }]);
  refused("transcript", ["nova", 1.5]);
  refused("transcript", ["nova", -2]);
  refused("setKey", ["nobody", "k"]);
  refused("setKey", ["openai", ""]);
  refused("listModels", ["openai", "extra"]);
});

test("stream open messages are checked", () => {
  assert.deepEqual(checkStreamOpen({ id: "s1", topic: "transcript", botId: "nova", since: 4 }), {
    id: "s1",
    topic: "transcript",
    botId: "nova",
    since: 4,
  });
  assert.equal(checkStreamOpen({ id: "s1", topic: "transcript", botId: "nova", since: "4" }), undefined);
  assert.equal(checkStreamOpen({ id: "", topic: "transcript", botId: "nova", since: -1 }), undefined);
  assert.equal(checkStreamOpen({ id: "s1", botId: "nova", since: 4 }), undefined, "the topic is required");
  // Activity takes no other fields; anything extra is dropped.
  assert.deepEqual(checkStreamOpen({ id: "s2", topic: "activity", botId: "x" }), { id: "s2", topic: "activity" });
  assert.equal(checkStreamOpen({ id: "s2", topic: "everything" }), undefined);
  assert.equal(checkStreamOpen(null), undefined);
});

test("ipc: sandbox calls are checked", () => {
  const ok = (name: string, args: unknown[]) => assert.equal(typeof checkCall(name, args), "object", name);
  const bad = (name: string, args: unknown[]) => assert.equal(typeof checkCall(name, args), "string", name);
  ok("sandboxes", []);
  ok("setSandboxKey", ["e2b", "e2b_key"]);
  bad("setSandboxKey", ["e2b", ""]);
  bad("setSandboxKey", ["../x", "k"]);
  ok("removeSandboxKey", ["daytona"]);
  ok("botSandbox", ["nova"]);
  ok("setBotSandbox", ["nova", "boat"]);
  bad("setBotSandbox", ["nova", "Boat Cloud"]);
});

test("ipc: voice calls are checked (audio size and type, speed, text)", () => {
  const ok = (name: string, args: unknown[]) => assert.equal(typeof checkCall(name, args), "object", name);
  const bad = (name: string, args: unknown[]) => assert.equal(typeof checkCall(name, args), "string", name);
  const clip = new Uint8Array([1, 2, 3]);
  ok("voiceVoices", []);
  ok("voiceLanguages", []);
  ok("transcribe", [clip, "audio/wav"]);
  ok("transcribe", [clip, "audio/wav", "en"]);
  bad("transcribe", [new Uint8Array(0), "audio/wav"]);
  bad("transcribe", [clip, "text/plain"]);
  bad("transcribe", ["not audio", "audio/wav"]);
  ok("speak", ["Hello"]);
  ok("speak", ["Hello", "nova", "en_US-lessac-medium", 1.25]);
  bad("speak", [""]);
  bad("speak", ["x".repeat(4001)]);
  bad("speak", ["Hello", "nova", "v", 3]);
  ok("voiceTurn", ["nova", clip, "audio/wav"]);
  bad("voiceTurn", ["nova", clip, "video/webm"]);
  ok("updateBot", ["nova", { voice: { voice: "v", speed: 1, language: "auto" } }]);
  ok("updateBot", ["nova", { voice: null }]);
  bad("updateBot", ["nova", { voice: { speed: 9 } }]);
  bad("updateBot", ["nova", { voice: { pitch: 1 } }]);
});

test("ipc: voice settings calls are checked", () => {
  const ok = (name: string, args: unknown[]) => assert.equal(typeof checkCall(name, args), "object", name);
  const bad = (name: string, args: unknown[]) => assert.equal(typeof checkCall(name, args), "string", name);
  ok("voiceSettings", []);
  ok("setVoiceSettings", [{ provider: "local", whisperUrl: "http://127.0.0.1:8080" }]);
  bad("setVoiceSettings", [{ provider: "cloud" }]);
  bad("setVoiceSettings", [{ whisperUrl: "file:///etc" }]);
  bad("setVoiceSettings", [{ other: 1 }]);
  ok("checkVoice", [{}]);
  ok("checkVoice", [{ piperUrl: "http://127.0.0.1:5000" }]);
  bad("checkVoice", [{ piperUrl: "ftp://x" }]);
  ok("setVoiceKey", ["sk-abc"]);
  bad("setVoiceKey", [""]);
  ok("removeVoiceKey", []);
});

test("ipc: teach calls are checked (frames, type, length, the reviewed skill) (#261)", () => {
  const ok = (name: string, args: unknown[]) => assert.equal(typeof checkCall(name, args), "object", name);
  const bad = (name: string, args: unknown[]) => assert.equal(typeof checkCall(name, args), "string", name);
  const frame = new Uint8Array([1, 2, 3]);
  ok("teachInfo", ["nova"]);
  bad("teachInfo", [""]);
  ok("teachDraft", ["nova", [frame, frame], "image/jpeg", 12]);
  ok("teachDraft", ["nova", [frame], "image/png", 0, "my weekly report"]);
  bad("teachDraft", ["nova", [], "image/jpeg", 1]);
  bad("teachDraft", ["nova", Array(17).fill(frame), "image/jpeg", 1]);
  bad("teachDraft", ["nova", ["text"], "image/jpeg", 1]);
  bad("teachDraft", ["nova", [frame], "image/gif", 1]);
  bad("teachDraft", ["nova", [frame], "image/jpeg", -1]);
  bad("teachDraft", ["nova", [frame], "image/jpeg", 1, "x".repeat(2001)]);
  ok("teachSave", ["nova", { name: "weekly-report", description: "Sends it.", steps: ["Open", "Send"] }]);
  bad("teachSave", ["nova", { name: "x", description: "y", steps: "one" }]);
  bad("teachSave", ["nova", { name: "x", description: "y", steps: Array(31).fill("s") }]);
});

test("ipc: a cancellable call's id is checked", async () => {
  const { isCallId } = await import("../src/shared/ipc.ts");
  assert.equal(isCallId("3f1c-uuid"), true);
  assert.equal(isCallId(""), false);
  assert.equal(isCallId("x".repeat(65)), false);
  assert.equal(isCallId(7), false);
});

test("team (#402): invites, the team's name and settings, and handing over are checked for shape", () => {
  const ok = (name: string, args: unknown[]) => assert.equal(typeof checkCall(name, args), "object", name);
  const bad = (name: string, args: unknown[]) => assert.equal(typeof checkCall(name, args), "string", name);
  ok("invite", [{}]);
  ok("invite", [{ emails: ["ana@example.com"], role: "admin", expiresInDays: 30 }]);
  bad("invite", [{ expiresInDays: 0 }]);
  bad("invite", [{ expiresInDays: 31 }]);
  bad("invite", [{ role: "owner" }]);
  bad("invite", [{ emails: "ana@example.com" }]);
  bad("invite", [{ emails: Array.from({ length: 21 }, (_, i) => `p${i}@example.com`) }]);
  bad("invite", [{ token: "x" }]);
  bad("invite", []);
  ok("updateTeam", [{ name: "Mia's team" }]);
  ok("updateTeam", [{ invitesByAdminsOnly: false, membersEditTeamBots: true, inviteMailboxId: null }]);
  ok("updateTeam", [{ inviteMailboxId: "mb-work" }]);
  bad("updateTeam", [{ membersEditTeamBots: "yes" }]);
  bad("updateTeam", [{ owner: "x" }]);
  bad("updateTeam", [{ name: "x".repeat(201) }]);
  ok("transferOwnership", ["p-bo"]);
  bad("transferOwnership", [""]);
  bad("transferOwnership", []);
});

test("team bots (#402): adding to the team, proposals and team memory are checked for shape", () => {
  const ok = (name: string, args: unknown[]) => assert.equal(typeof checkCall(name, args), "object", name);
  const bad = (name: string, args: unknown[]) => assert.equal(typeof checkCall(name, args), "string", name);
  ok("addBotToTeam", ["nova", true]);
  bad("addBotToTeam", ["nova", "yes"]);
  ok("addBotToTeam", ["nova", ["API_KEY"]]);
  ok("addBotToTeam", ["nova", []]);
  bad("addBotToTeam", ["nova", ["not a name"]]);
  ok("inviteLink", ["inv-1"]);
  ok("botSecretNames", ["nova"]);
  bad("botSecretNames", []);
  bad("inviteLink", []);
  bad("addBotToTeam", ["nova"]);
  ok("listProposals", ["nova"]);
  ok("decideProposal", ["nova", "p1", "approve"]);
  ok("decideProposal", ["nova", "p1", "reject"]);
  bad("decideProposal", ["nova", "p1", "maybe"]);
  bad("decideProposal", ["nova", "", "approve"]);
  ok("promoteMemories", ["nova", ["m1", "m2"]]);
  bad("promoteMemories", ["nova", []]);
  bad("promoteMemories", ["nova", "m1"]);
  bad("promoteMemories", ["nova", Array.from({ length: 201 }, (_, i) => `m${i}`)]);
  ok("teamMemories", ["nova"]);
  ok("demoteMemories", ["nova", ["m1"]]);
  bad("demoteMemories", ["nova", [1]]);
  ok("deleteTeamMemory", ["nova", "m1"]);
  bad("deleteTeamMemory", ["nova"]);
});
