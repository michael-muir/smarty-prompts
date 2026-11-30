// Settings › Connected apps logic (#34): status lines, menus, the catalog, the custom app form, and sign-in URLs.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { PublicConnector } from "../../server/src/types.ts";
import {
  botsText,
  catalogRows,
  customProblems,
  customToNew,
  emptyCustom,
  menuFor,
  needsAttention,
  signInOutcome,
  splitCommand,
  statusText,
  wantsSignIn,
} from "../src/renderer/src/connectors/connector-view.ts";
import { checkCall, isSignInUrl } from "../src/shared/ipc.ts";

const app = (extra: Partial<PublicConnector> = {}): PublicConnector => ({
  id: "c1",
  name: "Linear",
  catalogId: "linear",
  transport: { kind: "url", url: "https://mcp.linear.app/mcp", headerNames: [] },
  enabled: true,
  bots: "all",
  permissions: {},
  createdAt: 0,
  status: "ready",
  signedIn: true,
  tools: [{ name: "list_issues", description: "", readOnly: true, permission: "allow" }],
  ...extra,
});

test("connected apps: status lines and what needs attention", () => {
  assert.equal(statusText(app()), "Ready · 1 tool");
  assert.equal(statusText(app({ status: "needs-sign-in" })), "Sign in needed");
  assert.equal(statusText(app({ status: "error", error: "spawn npx ENOENT" })), "Couldn't connect: spawn npx ENOENT");
  assert.equal(statusText(app({ enabled: false })), "Turned off");
  assert.equal(statusText(app({ status: "off", signedIn: false })), "Sign in needed", "a catalog app not signed in");
  const cmd = app({
    catalogId: undefined,
    status: "off",
    transport: { kind: "command", command: "x", args: [], envNames: [] },
  });
  assert.equal(statusText(cmd), "Connects when a bot needs it");
  assert.equal(needsAttention(app({ status: "error" })), true);
  assert.equal(needsAttention(app({ status: "error", enabled: false })), false);
});

test("connected apps: the menu, bots and catalog", () => {
  assert.deepEqual(menuFor(app()), ["refresh", "sign-out", "off", "remove"]);
  assert.deepEqual(menuFor(app({ signedIn: false })), ["refresh", "sign-in", "off", "remove"]);
  assert.deepEqual(menuFor(app({ signedIn: false, enabled: false })), ["on", "remove"], "no sign-in while off");
  assert.deepEqual(menuFor(app({ enabled: false })), ["sign-out", "on", "remove"], "signing out works while off");
  // A sign-in under way.
  assert.equal(signInOutcome(app()), "ready");
  assert.equal(signInOutcome(app({ status: "needs-sign-in" })), "waiting");
  assert.equal(signInOutcome(app({ status: "needs-sign-in", error: "the last sign-in didn't finish" })), "over");
  assert.equal(signInOutcome(app({ status: "error" })), "over");
  assert.equal(signInOutcome(undefined), "over");
  assert.equal(wantsSignIn(app({ status: "off", signedIn: false })), true, "a catalog app never signed in to");
  assert.equal(needsAttention(app({ status: "off", signedIn: false })), true);
  assert.equal(wantsSignIn(app({ status: "off", signedIn: false, enabled: false })), false);
  const cmd = app({ transport: { kind: "command", command: "x", args: [], envNames: [] }, enabled: false });
  assert.deepEqual(menuFor(cmd), ["on", "remove"]);
  const names = new Map([["nova", "Nova"]]);
  assert.equal(botsText("all", names), "All bots");
  assert.equal(botsText(["nova"], names), "Nova");
  assert.equal(botsText(["nova", "pixel"], names), "2 bots");
  assert.equal(botsText([], names), "No bots");
  const rows = catalogRows(
    [
      { id: "linear", name: "Linear", url: "https://a", description: "" },
      { id: "notion", name: "Notion", url: "https://b", description: "" },
    ],
    [app()],
  );
  assert.deepEqual(
    rows.map((r) => [r.id, r.added]),
    [
      ["linear", true],
      ["notion", false],
    ],
  );
});

test("connected apps: a command line splits as a shell would", () => {
  assert.deepEqual(splitCommand("npx -y @acme/mcp-server"), { command: "npx", args: ["-y", "@acme/mcp-server"] });
  assert.deepEqual(splitCommand("node \"C:\\My Tools\\server.js\" --name 'two words'"), {
    command: "node",
    args: ["C:\\My Tools\\server.js", "--name", "two words"],
  });
  assert.deepEqual(splitCommand('echo ""'), { command: "echo", args: [""] }, "an empty quoted argument is kept");
  assert.deepEqual(
    splitCommand('node server.js --dir "C:\\My Notes\\"'),
    { command: "node", args: ["server.js", "--dir", "C:\\My Notes\\"] },
    "a Windows path's last backslash",
  );
  assert.deepEqual(splitCommand('node "\\\\server\\share\\x.js"'), {
    command: "node",
    args: ["\\\\server\\share\\x.js"],
  });
  assert.deepEqual(splitCommand('echo "a \\"b c"'), { command: "echo", args: ['a "b c'] }, "a quote inside a word");
  assert.equal(splitCommand('node "unclosed'), undefined);
  assert.equal(splitCommand("   "), undefined);
});

test("connected apps: the custom app form", () => {
  const empty = customProblems(emptyCustom());
  assert.match(empty.name ?? "", /name/);
  assert.match(empty.target ?? "", /https/);
  const url = { ...emptyCustom(), name: "Docs", url: "https://mcp.example.com/mcp" };
  assert.deepEqual(customProblems(url), {});
  assert.match(customProblems({ ...url, url: "http://mcp.example.com" }).target ?? "", /https/);
  assert.deepEqual(customProblems({ ...url, url: "http://127.0.0.1:9000/mcp" }), {}, "http on this computer");
  assert.match(
    customProblems({ ...url, pairs: [{ name: "Authorization", value: "" }] }).pairs ?? "",
    /name and a value/,
  );
  assert.match(
    customProblems({
      ...url,
      pairs: [
        { name: "A", value: "1" },
        { name: "A", value: "2" },
      ],
    }).pairs ?? "",
    /once/,
  );
  assert.deepEqual(customToNew({ ...url, pairs: [{ name: " Authorization ", value: "Bearer x" }] }), {
    name: "Docs",
    transport: { kind: "url", url: "https://mcp.example.com/mcp" },
    headers: { Authorization: "Bearer x" },
  });
  const cmd = { ...emptyCustom(), name: "Notes", kind: "command" as const, commandLine: "npx -y notes" };
  assert.deepEqual(customToNew({ ...cmd, pairs: [{ name: "NOTES_DIR", value: "/tmp" }] }), {
    name: "Notes",
    transport: { kind: "command", command: "npx", args: ["-y", "notes"] },
    env: { NOTES_DIR: "/tmp" },
  });
  assert.match(customProblems({ ...cmd, commandLine: 'npx "x' }).target ?? "", /quote/);
});

test("connected apps: main opens only secure sign-in pages, and checks what the page sends", () => {
  assert.equal(isSignInUrl("https://linear.app/oauth/authorize?x=1"), true);
  assert.equal(isSignInUrl("http://127.0.0.1:4000/authorize"), true);
  assert.equal(isSignInUrl("http://evil.example/authorize"), false);
  assert.equal(isSignInUrl("file:///etc/passwd"), false);
  assert.equal(isSignInUrl("javascript:alert(1)"), false);
  assert.equal(typeof checkCall("updateConnector", ["c1", { permissions: { x: "allow" } }]), "object");
  assert.equal(typeof checkCall("updateConnector", ["c1", { permissions: { x: "always" } }]), "string");
  assert.equal(typeof checkCall("addConnector", [{ name: "A", transport: { kind: "ftp", url: "x" } }]), "string");
  assert.equal(
    typeof checkCall("addConnector", [{ name: "A", transport: { kind: "url", url: "https://a" } }]),
    "object",
  );
});
