// Settings page logic: provider hints, key status, model choices and server addresses.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Account, ProviderSummary, TeamView } from "../../contracts/src/index.ts";
import {
  computerDescription,
  computerLabel,
  SLEEP_OPTIONS,
  sleepMinutes,
  sleepValue,
} from "../src/settings/computer-settings.ts";
import {
  canChangeGateway,
  checkServerAddress,
  isPlaceholder,
  keyStatus,
  modelChoices,
  providerHint,
  signinNote,
  takesServerAddress,
  versionText,
} from "../src/settings/settings-state.ts";

const p = (over: Partial<ProviderSummary>): ProviderSummary => ({
  id: "openai",
  label: "OpenAI",
  local: false,
  configured: false,
  needsKey: true,
  keySource: null,
  ...over,
});

test("settings: provider hints and placeholders", () => {
  assert.equal(providerHint(p({})), "needs a key");
  assert.equal(providerHint(p({ configured: true, keySource: "keychain" })), "");
  assert.equal(providerHint(p({ id: "ollama", local: true, needsKey: false, configured: true })), "local");
  const codex = p({ id: "codex", needsKey: false });
  assert.ok(isPlaceholder(codex));
  assert.equal(providerHint(codex), "coming later");
  assert.ok(!isPlaceholder(p({})), "a provider that needs a key isn't a placeholder");
});

test("settings: key status says where the key comes from, never the key", () => {
  assert.equal(keyStatus(p({})), "No key yet");
  assert.equal(keyStatus(p({ keySource: "keychain", configured: true })), "Saved in your keychain");
  assert.equal(keyStatus(p({ keySource: "env", configured: true })), "From an environment variable");
  assert.equal(keyStatus(p({ needsKey: false, local: true })), "No key needed");
});

test("settings: model choices keep the current model even when it isn't listed", () => {
  assert.deepEqual(modelChoices(["b", "a"], undefined), ["a", "b"]);
  assert.deepEqual(modelChoices(["b", "a"], "a"), ["a", "b"]);
  assert.deepEqual(modelChoices([], "my-custom"), ["my-custom"]);
});

test("settings: server addresses", () => {
  assert.ok(takesServerAddress("ollama"));
  assert.ok(!takesServerAddress("openai"));
  assert.deepEqual(checkServerAddress("  http://10.0.0.5:11434/v1/ "), { ok: true, url: "http://10.0.0.5:11434/v1" });
  assert.deepEqual(checkServerAddress(""), { ok: true, url: undefined });
  assert.equal(checkServerAddress("localhost:11434").ok, false);
  assert.equal(checkServerAddress("file:///etc/passwd").ok, false);
});

test("models page: a Codex or Cursor bot in a container is told its container holds a copy of the sign-in", () => {
  const container = { mode: "container", runtime: "podman" } as const;
  assert.match(signinNote("codex", container) ?? "", /copy of your Codex sign-in/);
  assert.match(signinNote("cursor", container) ?? "", /copy of your Cursor sign-in/);
  assert.equal(signinNote("claude", container), undefined, "other providers hold none");
  assert.equal(signinNote("codex", { mode: "folder", reason: "x" }), undefined, "no container, no copy");
  assert.equal(signinNote("codex", undefined), undefined);
});

test("computer page: the sleep choices map to the gateway's setting and back", () => {
  assert.deepEqual(
    SLEEP_OPTIONS.map((o) => o.label),
    ["15 minutes", "30 minutes", "1 hour", "4 hours", "Never"],
  );
  assert.equal(sleepValue(null), "never");
  assert.equal(sleepValue(60), "60");
  assert.equal(sleepMinutes("never"), null);
  assert.equal(sleepMinutes("240"), 240);
  assert.equal(computerLabel({ mode: "container", runtime: "podman" }), "Containers (Podman)");
  assert.match(computerDescription({ mode: "folder", reason: "no Docker or Podman found" }) ?? "", /Install Docker/);
});

test("settings: the version row shows the number, a placeholder until it's read, or Unknown if it can't be", () => {
  assert.equal(versionText("0.1.0-rc.2"), "0.1.0-rc.2");
  assert.equal(versionText(undefined), "…");
  assert.equal(versionText(null), "Unknown");
  assert.equal(versionText(""), "Unknown");
});

test("settings (#373): the resume switch is editable without accounts and for owners and admins, not members", () => {
  const person = (role: "owner" | "admin" | "member") => ({ id: role, name: role, role }) as unknown as Account;
  const team = (me: Account | null): TeamView => ({ me, people: [], invites: [] });
  assert.equal(canChangeGateway(undefined), false, "not while the team is being read");
  assert.equal(canChangeGateway(team(null)), true, "a gateway without accounts");
  assert.equal(canChangeGateway(team(person("owner"))), true);
  assert.equal(canChangeGateway(team(person("admin"))), true);
  assert.equal(canChangeGateway(team(person("member"))), false);
});
