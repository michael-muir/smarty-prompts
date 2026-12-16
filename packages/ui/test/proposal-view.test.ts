// Team bots in words (issue 402): who adds and decides, proposals described, and the proposed-edit note.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Account, Proposal, PublicBot } from "../../contracts/src/index.ts";
import {
  canAddToTeam,
  decidesFor,
  failText,
  isProposed,
  PROPOSED_TEXT,
  proposalLine,
  proposalSummary,
  sortProposals,
} from "../src/team/proposal-view.ts";

const at = "2026-12-01T00:00:00.000Z";
const person = (id: string, role: Account["role"]): Account => ({ id, name: id, role, createdAt: at });
const bot = (extra: Partial<PublicBot> = {}): PublicBot => ({
  id: "nova",
  name: "Nova",
  provider: "fake",
  avatar: { shape: "circle", color: "green" },
  sharing: { ownerId: "bo", visibility: "private" },
  ...extra,
});

test("who adds and decides (issue 402): the bot's owner adds; it, the team's owner and admins decide", () => {
  const bo = person("bo", "member");
  assert.equal(canAddToTeam(bo, bot()), true);
  assert.equal(canAddToTeam(person("cy", "admin"), bot()), false, "only the bot's owner");
  assert.equal(canAddToTeam(bo, bot({ team: true })), false, "only once");
  assert.equal(canAddToTeam(null, bot()), false);
  const teamBot = bot({ team: true, ownerId: "bo" });
  assert.equal(decidesFor(bo, teamBot), true);
  assert.equal(decidesFor(person("cy", "admin"), teamBot), true);
  assert.equal(decidesFor(person("mia", "owner"), teamBot), true);
  assert.equal(decidesFor(person("al", "member"), teamBot), false);
});

const proposal = (change: Proposal["change"], extra: Partial<Proposal> = {}): Proposal => ({
  id: "p1",
  botId: "nova",
  by: "al",
  change,
  createdAt: 1,
  status: "pending",
  ...extra,
});

test("proposal words (issue 402): what it would change, and its status", () => {
  const say = (method: string, path: string, body: Record<string, unknown>) =>
    proposalSummary(proposal({ method, path, body }));
  assert.equal(say("PATCH", "", { name: "Nova 2" }), "Rename to Nova 2");
  assert.equal(say("PATCH", "", { avatar: { shape: "circle" } }), "Change its look");
  assert.equal(say("PATCH", "", { model: "x" }), "Change its model");
  assert.equal(say("POST", "routines", { name: "Digest" }), "Add the routine Digest");
  assert.equal(say("PATCH", "routines/r1", { paused: true }), "Pause a routine");
  assert.equal(say("DELETE", "routines/r1", {}), "Delete a routine");
  assert.equal(say("PUT", "sandbox", {}), "Move its computer");
  assert.equal(say("POST", "memory/promote", { factIds: ["a"] }), "Share 1 fact with the team");
  assert.equal(say("POST", "memory/promote", { factIds: ["a", "b"] }), "Share 2 facts with the team");
  const p = proposal({ method: "PATCH", path: "", body: {} });
  assert.equal(proposalLine(p, "Al", true), "Al · Waiting for review");
  assert.equal(proposalLine({ ...p, status: "approved" }, "Al", false), "Approved");
  const sorted = sortProposals([
    { ...p, id: "old", status: "rejected", createdAt: 5 },
    { ...p, id: "a", createdAt: 1 },
    { ...p, id: "b", createdAt: 2 },
  ]);
  assert.deepEqual(
    sorted.map((x) => x.id),
    ["b", "a", "old"],
  );
});

test("failText (issue 402): a proposed change reads as the note; a refusal keeps its reason", () => {
  const proposed = Object.assign(new Error(PROPOSED_TEXT), { status: 202 });
  assert.equal(isProposed(proposed), true);
  assert.equal(failText("Couldn't rename", proposed), PROPOSED_TEXT);
  assert.equal(failText("Couldn't rename", Object.assign(new Error("No"), { status: 403 })), "Couldn't rename: No");
  assert.equal(isProposed("x"), false);
});
