// The live view of a bot's computer (#107): what the panel card says, and how the view moves between its phases.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  canOpen,
  cardState,
  gatewayIsLocal,
  nextPhase,
  phaseText,
  type ViewPhase,
} from "../src/renderer/src/computer/computer-state.ts";

test("live view: the card names the computer's state, and opens only a container", () => {
  assert.equal(cardState(undefined), "…");
  assert.equal(cardState({ kind: "folder" }), "Local folder");
  assert.equal(cardState({ kind: "container", state: "absent" }), "Not started");
  assert.equal(cardState({ kind: "container", state: "asleep" }), "Asleep");
  assert.equal(cardState({ kind: "container", state: "awake" }), "Awake");
  assert.equal(canOpen({ kind: "folder" }), false);
  assert.equal(canOpen({ kind: "container", state: "asleep" }), true);
  assert.equal(canOpen(undefined), false);
});

test("live view: waking, connecting, the desktop; then asleep when it goes; failures say why", () => {
  let p: ViewPhase = nextPhase({ phase: "waking" }, { type: "wake", existed: false });
  assert.deepEqual(p, { phase: "creating" }, "a computer not made yet is set up");
  assert.equal(phaseText(p), "Setting up the computer…");
  p = nextPhase(p, { type: "woken" });
  assert.equal(phaseText(p), "Connecting…");
  p = nextPhase(p, { type: "connected" });
  assert.deepEqual(p, { phase: "settled" });
  assert.equal(phaseText(p), undefined, "the desktop shows");
  p = nextPhase(p, { type: "disconnected", clean: true });
  assert.deepEqual(p, { phase: "asleep" }, "the connection ending while shown: the computer went to sleep");
  assert.equal(phaseText(p), "The computer is asleep.");

  assert.deepEqual(nextPhase({ phase: "waking" }, { type: "wake", existed: true }), { phase: "waking" });
  assert.deepEqual(nextPhase({ phase: "connecting" }, { type: "disconnected", clean: false }), {
    phase: "failed",
    reason: "Couldn't reach the desktop.",
  });
  assert.deepEqual(nextPhase({ phase: "waking" }, { type: "failed", reason: "Podman isn't running" }), {
    phase: "failed",
    reason: "Podman isn't running",
  });
  assert.deepEqual(nextPhase({ phase: "asleep" }, { type: "disconnected", clean: true }), { phase: "asleep" });
});

test("live view: offered only when the gateway is on this computer, where the desktop's address points", () => {
  assert.equal(gatewayIsLocal("http://127.0.0.1:53511"), true);
  assert.equal(gatewayIsLocal("http://localhost:8787"), true);
  assert.equal(gatewayIsLocal("http://[::1]:8787"), true);
  assert.equal(gatewayIsLocal("https://gateway.example.com"), false);
  assert.equal(gatewayIsLocal("not a url"), false);
});
