// The model roles editor's rows (#165 UI): which providers can fill a role, moving and changing rows, and the roles
// the gateway gets.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ModelRef, ProviderSummary } from "../../contracts/src/index.ts";
import {
  changeRef,
  moveRef,
  newRef,
  removeRef,
  roleProviders,
  rolesSummary,
  toRoles,
} from "../src/settings/model-roles.ts";

const providers: ProviderSummary[] = [
  { id: "claude", label: "Claude", local: false, configured: false, needsKey: true, keySource: null },
  { id: "openai", label: "OpenAI", local: false, configured: true, needsKey: true, keySource: "keychain" },
  { id: "ollama", label: "Ollama", local: true, configured: true, needsKey: false, keySource: null },
];

const a: ModelRef = { provider: "openai", model: "gpt-5.4" };
const b: ModelRef = { provider: "ollama", model: "llama3.2" };
const c: ModelRef = { provider: "openai", model: "gpt-5.4-mini", thinking: "low" };

test("roles: only providers that can run fill a role; a new row starts on the first, default model", () => {
  assert.deepEqual(
    roleProviders(providers).map((p) => p.id),
    ["openai", "ollama"],
  );
  assert.deepEqual(newRef(providers), { provider: "openai", model: "" });
  assert.equal(newRef([]), undefined);
});

test("roles: rows move, stay put at the ends, and go", () => {
  assert.deepEqual(moveRef([a, b, c], 2, -1), [a, c, b]);
  assert.deepEqual(moveRef([a, b, c], 0, -1), [a, b, c]);
  assert.deepEqual(moveRef([a, b, c], 2, 1), [a, b, c]);
  assert.deepEqual(removeRef([a, b, c], 1), [a, c]);
});

test("roles: a new provider starts on its default model; thinking set and cleared; names trimmed", () => {
  assert.deepEqual(changeRef([a], 0, { provider: "ollama" }), [{ provider: "ollama", model: "" }]);
  assert.deepEqual(changeRef([a], 0, { model: "  gpt-5.5 " }), [{ provider: "openai", model: "gpt-5.5" }]);
  assert.deepEqual(changeRef([c], 0, { thinking: "high" }), [{ ...c, thinking: "high" }]);
  assert.deepEqual(changeRef([c], 0, { thinking: "" }), [{ provider: "openai", model: "gpt-5.4-mini" }]);
});

test("roles: what the gateway gets leaves out empty roles; the panel's summary", () => {
  assert.deepEqual(toRoles({ main: [], computerUse: [] }), {});
  assert.deepEqual(toRoles({ main: [a, b], approval: c, computerUse: [b] }), {
    main: [a, b],
    approval: c,
    computerUse: [b],
  });
  assert.equal(rolesSummary(undefined, providers), "The account's roles");
  assert.equal(rolesSummary({ main: [a, b] }, providers), "OpenAI · gpt-5.4, then 1 more");
  assert.equal(rolesSummary({ main: [{ provider: "ollama", model: "" }] }, providers), "Ollama · default model");
});
