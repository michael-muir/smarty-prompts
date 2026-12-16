// Team memory and team routines (#400): promoted facts reach everyone's runs; a team bot's routines are the team's.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MemoryStore } from "../src/memory/store.ts";
import { RoutineStore } from "../src/routines/store.ts";
import { MemorySecretStore } from "../src/secrets.ts";
import { teamInfo } from "../src/teams/info.ts";
import { ProposalStore } from "../src/teams/proposals.ts";
import type { Memory, Proposal, Routine } from "../src/types.ts";
import { member, owner, type Signed, type TeamGateway, withTeamGateway } from "./team-helpers.ts";

const mia = { id: "mia", teamOwner: true };
const bo = { id: "bo", teamOwner: false };

test("team facts reach everyone; personal facts only their person", () => {
  const dir = mkdtempSync(join(tmpdir(), "smarty-team-memory-"));
  try {
    const store = new MemoryStore(dir);
    const miaFact = store.add("nova", "The release is on Friday", undefined, {}, mia);
    const boFact = store.add("nova", "Bo likes short answers", undefined, {}, bo);
    assert.equal(miaFact.scope, undefined, "personal by default");
    assert.deepEqual(
      store.visibleTo("nova", bo).map((m) => m.id),
      [boFact.id],
    );
    const [promoted] = store.promote("nova", [miaFact.id]);
    assert.equal(promoted?.scope, "team");
    // Bo's runs now see the team fact and Bo's own; Mia's see the team fact, not Bo's.
    assert.deepEqual(new Set(store.visibleTo("nova", bo).map((m) => m.id)), new Set([miaFact.id, boFact.id]));
    assert.deepEqual(
      store.visibleTo("nova", mia).map((m) => m.id),
      [miaFact.id],
    );
    assert.match(store.access("nova", "run", () => ({}), bo)?.context("release") ?? "", /Friday/);
    // Only on that bot.
    assert.deepEqual(store.visibleTo("echo", bo), []);
    assert.throws(() => store.promote("echo", [boFact.id]), /aren't this bot's/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

type Team = TeamGateway & { mia: Signed; bo: Signed; memory: MemoryStore; routines: RoutineStore };

async function withTeam(run: (t: Team) => Promise<void>): Promise<void> {
  const proposals = new ProposalStore(":memory:");
  let memory: MemoryStore | undefined;
  let routines: RoutineStore | undefined;
  try {
    await withTeamGateway(
      async (g) => {
        if (!memory || !routines) throw new Error("no stores");
        g.gateway.useRoutines(routines);
        const m = await owner(g.base);
        const b = await member(g.base, m, "Bo");
        await run({ ...g, mia: m, bo: b, memory, routines });
      },
      (dir) => {
        memory = new MemoryStore(dir);
        routines = new RoutineStore(dir, new MemorySecretStore());
        return { memory: { store: memory, secrets: () => ({}) }, routines, proposals };
      },
    );
  } finally {
    proposals.close();
  }
}

const api = (t: Team, who: Signed, method: string, path: string, body?: unknown) =>
  fetch(`${t.base}/api/v1${path}`, {
    method,
    headers: who.headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const ownerOf = (t: Team, id: string) => ({ id, teamOwner: id === t.mia.id });

test("promoting makes a fact the team's; only a team bot, only the person's own facts", async () => {
  await withTeam(async (t) => {
    const fact = t.memory.add("nova", "Deploys go out on Tuesdays", undefined, {}, ownerOf(t, t.mia.id));
    assert.equal((await api(t, t.mia, "POST", "/bots/nova/memory/promote", { factIds: [fact.id] })).status, 400);
    await api(t, t.mia, "POST", "/bots/nova/team", { keepSecrets: true });
    assert.equal((await api(t, t.mia, "POST", "/bots/nova/memory/promote", { factIds: "x" })).status, 400);
    const res = await api(t, t.mia, "POST", "/bots/nova/memory/promote", { factIds: [fact.id] });
    assert.equal(res.status, 200);
    const { memories } = (await res.json()) as { memories: Memory[] };
    assert.equal(memories[0]?.scope, "team");
    // Someone else's fact reads as missing, even for the team's owner.
    const bos = t.memory.add("nova", "Bo's note", undefined, {}, ownerOf(t, t.bo.id));
    assert.equal((await api(t, t.mia, "POST", "/bots/nova/memory/promote", { factIds: [bos.id] })).status, 404);
  });
});

test("a member's promote is a proposal, applied as theirs when approved", async () => {
  await withTeam(async (t) => {
    await api(t, t.mia, "POST", "/bots/nova/team", { keepSecrets: true });
    const fact = t.memory.add("nova", "The office closes at six", undefined, {}, ownerOf(t, t.bo.id));
    const res = await api(t, t.bo, "POST", "/bots/nova/memory/promote", { factIds: [fact.id] });
    assert.equal(res.status, 202);
    const { proposal } = (await res.json()) as { proposal: Proposal };
    assert.equal(t.memory.get(fact.id)?.scope, undefined, "not yet");
    const ok = await api(t, t.mia, "POST", `/bots/nova/proposals/${proposal.id}`, { decision: "approve" });
    assert.equal(ok.status, 200);
    assert.equal(t.memory.get(fact.id)?.scope, "team");
    // Mia's runs with Nova now see it.
    assert.ok(t.memory.visibleTo("nova", ownerOf(t, t.mia.id)).some((m) => m.id === fact.id));
  });
});

test("the bot's owner and admins list, demote and delete team facts; a member is refused", async () => {
  await withTeam(async (t) => {
    await api(t, t.mia, "POST", "/bots/nova/team", { keepSecrets: true });
    const a = t.memory.add("nova", "Fact A", undefined, {}, ownerOf(t, t.bo.id));
    const b = t.memory.add("nova", "Fact B", undefined, {}, ownerOf(t, t.bo.id));
    t.memory.promote("nova", [a.id, b.id]);
    // A member can't list, demote or delete them.
    assert.equal((await api(t, t.bo, "GET", "/bots/nova/memory?scope=team")).status, 403);
    assert.equal((await api(t, t.bo, "POST", "/bots/nova/memory/demote", { factIds: [a.id] })).status, 403);
    assert.equal((await api(t, t.bo, "DELETE", `/bots/nova/memory/${b.id}`)).status, 403);
    const listed = (await (await api(t, t.mia, "GET", "/bots/nova/memory?scope=team")).json()) as {
      memories: Memory[];
    };
    assert.deepEqual(new Set(listed.memories.map((m) => m.id)), new Set([a.id, b.id]));
    // Demoted: back to Bo, personal; Mia's runs no longer see it.
    const demoted = await api(t, t.mia, "POST", "/bots/nova/memory/demote", { factIds: [a.id] });
    assert.equal(demoted.status, 200);
    assert.equal(t.memory.get(a.id)?.scope, undefined);
    assert.equal(t.memory.get(a.id)?.personId, t.bo.id);
    assert.ok(!t.memory.visibleTo("nova", ownerOf(t, t.mia.id)).some((m) => m.id === a.id));
    assert.equal((await api(t, t.mia, "POST", "/bots/nova/memory/demote", { factIds: [a.id] })).status, 404);
    // Only team facts can be deleted here.
    assert.equal((await api(t, t.mia, "DELETE", `/bots/nova/memory/${a.id}`)).status, 404);
    assert.equal((await api(t, t.mia, "DELETE", `/bots/nova/memory/${b.id}`)).status, 204);
    assert.equal(t.memory.get(b.id), undefined);
  });
});

test("a team bot's routine is the team's, and runs as its owner", async () => {
  await withTeam(async (t) => {
    await api(t, t.mia, "POST", "/bots/nova/team", { keepSecrets: true });
    t.auth.setRole(t.bo.id, "admin");
    const res = await api(t, t.bo, "POST", "/bots/nova/routines", {
      name: "Digest",
      prompt: "sum",
      schedule: "0 8 * * *",
    });
    assert.equal(res.status, 201);
    const made = (await res.json()) as Routine;
    assert.equal(made.forTeam, true);
    assert.deepEqual(t.auth.ownership("routine", made.id), { ownerId: t.bo.id, visibility: "team" });
    // Its runs belong to Bo, its owner: Bo's memory, vault and approvals.
    assert.equal(teamInfo(t.auth).routineOwner(made.id, "nova"), t.bo.id);
    // Mia sees it.
    const list = (await (await api(t, t.mia, "GET", "/bots/nova/routines")).json()) as Routine[];
    assert.ok(list.some((r) => r.id === made.id));
  });
});
