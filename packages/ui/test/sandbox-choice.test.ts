// Where bots' computers run (#170): key states, which providers a bot can move to, and the confirm text.
import assert from "node:assert/strict";
import { test } from "node:test";
import { canMoveTo, keyState, labelOf, moveText } from "../src/computer/sandbox-choice.ts";

const docker = { id: "docker", label: "Docker or Podman", needsKey: false, hasKey: false };
const e2b = { id: "e2b", label: "E2B", needsKey: true, hasKey: true };
const boat = { id: "boat", label: "Boat", needsKey: true, hasKey: false };

test("sandbox choice: key states never show a key", () => {
  assert.equal(keyState(docker), "");
  assert.equal(keyState(e2b), "Key saved");
  assert.equal(keyState(boat), "Needs a key");
});

test("sandbox choice: a bot moves only to another provider that has what it needs", () => {
  assert.deepEqual(canMoveTo(e2b, "docker"), { ok: true });
  assert.deepEqual(canMoveTo(docker, "docker"), { ok: false, why: "Runs here now" });
  assert.deepEqual(canMoveTo(boat, "docker"), { ok: false, why: "Add its key in Settings › Computer" });
});

test("sandbox choice: the confirm step names where the files go", () => {
  assert.equal(labelOf([docker, e2b], "e2b"), "E2B");
  assert.match(moveText("E2B"), /^Files move to E2B\./);
});
