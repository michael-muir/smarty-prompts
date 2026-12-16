// Team bots and change proposals (#399): adding a bot to the team, members' edits as proposals, approving them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { canEditDirectly } from "../src/auth/access.ts";
import { RoutineStore } from "../src/routines/store.ts";
import { MemorySecretStore } from "../src/secrets.ts";
import { ProposalStore } from "../src/teams/proposals.ts";
import type { Proposal, PublicBot } from "../src/types.ts";
import { member, owner, type Signed, type TeamGateway, withTeamGateway } from "./team-helpers.ts";

const call = (who: Signed, method: string, body?: unknown) => ({
  method,
  headers: who.headers,
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

type Team = TeamGateway & {
  mia: Signed;
  bo: Signed;
  routines: RoutineStore;
  proposals: ProposalStore;
  decided: Proposal[];
};

async function withTeam(run: (t: Team) => Promise<void>): Promise<void> {
  const proposals = new ProposalStore(":memory:");
  const decided: Proposal[] = [];
  let routines: RoutineStore | undefined;
  try {
    await withTeamGateway(
      async (g) => {
        if (!routines) throw new Error("no routines");
        g.gateway.useRoutines(routines);
        const mia = await owner(g.base);
        const bo = await member(g.base, mia, "Bo");
        await run({ ...g, mia, bo, routines, proposals, decided });
      },
      (dir) => {
        routines = new RoutineStore(dir, new MemorySecretStore());
        return {
          routines,
          proposals,
          onProposalDecided: (p: Proposal) => void decided.push(p),
        };
      },
    );
  } finally {
    proposals.close();
  }
}

const api = (t: Team, who: Signed, method: string, path: string, body?: unknown) =>
  fetch(`${t.base}/api/v1${path}`, call(who, method, body));

test("canEditDirectly: the bot's owner and the team's owner and admins; members only when allowed", () => {
  const bot = { ownerId: "bo" };
  assert.equal(canEditDirectly({ kind: "local" }, bot, false), true);
  assert.equal(canEditDirectly({ kind: "person", id: "mia", role: "owner" }, bot, false), true);
  assert.equal(canEditDirectly({ kind: "person", id: "ada", role: "admin" }, bot, false), true);
  assert.equal(canEditDirectly({ kind: "person", id: "bo", role: "member" }, bot, false), true);
  assert.equal(canEditDirectly({ kind: "person", id: "cy", role: "member" }, bot, false), false);
  assert.equal(canEditDirectly({ kind: "person", id: "cy", role: "member" }, bot, true), true);
});

test("proposal store: add, list, decide once, reopen, and survive in the database", () => {
  const store = new ProposalStore(":memory:");
  try {
    const p = store.add("nova", "bo", { method: "PATCH", path: "", body: { name: "Nova 2" } });
    assert.equal(p.status, "pending");
    assert.deepEqual(store.list("nova"), [p]);
    assert.equal(store.decide(p.id, "approved", "mia")?.status, "approved");
    assert.equal(store.decide(p.id, "rejected", "mia"), undefined, "decided only once");
    store.reopen(p.id);
    assert.equal(store.get(p.id)?.status, "pending");
    store.removeBot("nova");
    assert.deepEqual(store.list("nova"), []);
  } finally {
    store.close();
  }
});

test("a bot added to the team is listed for everyone, with its owner, last activity and routines", async () => {
  await withTeam(async (t) => {
    const echoRes = await api(t, t.bo, "POST", "/bots", { name: "Echo" });
    const echo = (await echoRes.json()) as PublicBot;
    // Private: Mia doesn't see it.
    const before = (await (await api(t, t.mia, "GET", "/bots")).json()) as PublicBot[];
    assert.ok(!before.some((b) => b.id === echo.id));
    // Only its owner adds it.
    assert.equal((await api(t, t.mia, "POST", `/bots/${echo.id}/team`, { keepSecrets: true })).status, 404);
    assert.equal((await api(t, t.bo, "POST", `/bots/${echo.id}/team`, {})).status, 400);
    // An entry, not a message: a run would outlive the test and write into its removed temp folder.
    t.store.append(echo.id, { kind: "notice", text: "hello" });
    t.routines.create(echo.id, { name: "Daily", prompt: "check", schedule: "0 9 * * *" });
    const added = await api(t, t.bo, "POST", `/bots/${echo.id}/team`, { keepSecrets: true });
    assert.equal(added.status, 200);
    const listed = ((await (await api(t, t.mia, "GET", "/bots")).json()) as PublicBot[]).find((b) => b.id === echo.id);
    assert.ok(listed, "listed for the team's owner");
    assert.equal(listed.team, true);
    assert.equal(listed.ownerId, t.bo.id);
    assert.equal(typeof listed.lastActiveAt, "number");
    assert.ok(Array.isArray(listed.routines));
    // Bo owns the routine (made before teams' ownership rows: the team owner's, private); Bo's own list shows what Bo sees.
    const bos = ((await (await api(t, t.bo, "GET", "/bots")).json()) as PublicBot[]).find((b) => b.id === echo.id);
    assert.ok(bos?.routines);
  });
});

test("secrets not kept leave the bot's scope; kept ones stay", async () => {
  await withTeam(async (t) => {
    t.bots.update("nova", { secretNames: ["API_KEY"] });
    assert.equal((await api(t, t.mia, "POST", "/bots/nova/team", { keepSecrets: true })).status, 200);
    assert.deepEqual(t.bots.get("nova")?.secretNames, ["API_KEY"]);
    assert.equal((await api(t, t.mia, "POST", "/bots/nova/team", { keepSecrets: false })).status, 200);
    assert.deepEqual(t.bots.get("nova")?.secretNames, []);
  });
});

test("a member's change to a team bot becomes a proposal; approving applies it and tells the proposer", async () => {
  await withTeam(async (t) => {
    assert.equal((await api(t, t.mia, "POST", "/bots/nova/team", { keepSecrets: true })).status, 200);
    const res = await api(t, t.bo, "PATCH", "/bots/nova", { name: "Nova Two" });
    assert.equal(res.status, 202);
    const { proposal } = (await res.json()) as { proposal: Proposal };
    assert.equal(proposal.by, t.bo.id);
    assert.deepEqual(proposal.change, { method: "PATCH", path: "", body: { name: "Nova Two" } });
    assert.equal(t.bots.get("nova")?.name, "Nova", "not applied");
    // Bo sees their own; Mia sees all.
    const bos = (await (await api(t, t.bo, "GET", "/bots/nova/proposals")).json()) as Proposal[];
    assert.equal(bos.length, 1);
    // A member can't decide.
    const denied = await api(t, t.bo, "POST", `/bots/nova/proposals/${proposal.id}`, { decision: "approve" });
    assert.equal(denied.status, 403);
    assert.equal(
      (await api(t, t.mia, "POST", `/bots/nova/proposals/${proposal.id}`, { decision: "maybe" })).status,
      400,
    );
    const ok = await api(t, t.mia, "POST", `/bots/nova/proposals/${proposal.id}`, { decision: "approve" });
    assert.equal(ok.status, 200);
    assert.equal(((await ok.json()) as PublicBot).name, "Nova Two", "answered as the direct edit is");
    assert.equal(t.bots.get("nova")?.name, "Nova Two");
    assert.equal(t.proposals.get(proposal.id)?.status, "approved");
    assert.deepEqual(
      t.decided.map((p) => [p.id, p.status]),
      [[proposal.id, "approved"]],
    );
    const again = await api(t, t.mia, "POST", `/bots/nova/proposals/${proposal.id}`, { decision: "approve" });
    assert.equal(again.status, 409);
  });
});

test("routine changes are proposals too, and an approved new routine is the proposer's", async () => {
  await withTeam(async (t) => {
    await api(t, t.mia, "POST", "/bots/nova/team", { keepSecrets: true });
    const res = await api(t, t.bo, "POST", "/bots/nova/routines", {
      name: "Standup",
      prompt: "summarize",
      schedule: "0 9 * * 1",
    });
    assert.equal(res.status, 202);
    assert.equal(t.routines.list("nova").length, 0);
    const { proposal } = (await res.json()) as { proposal: Proposal };
    const ok = await api(t, t.mia, "POST", `/bots/nova/proposals/${proposal.id}`, { decision: "approve" });
    assert.equal(ok.status, 201);
    const [made] = t.routines.list("nova");
    assert.ok(made);
    assert.equal(t.auth.ownership("routine", made.id)?.ownerId, t.bo.id);
  });
});

test("rejecting drops a proposal; a failed apply leaves it pending", async () => {
  await withTeam(async (t) => {
    await api(t, t.mia, "POST", "/bots/nova/team", { keepSecrets: true });
    const a = ((await (await api(t, t.bo, "PATCH", "/bots/nova", { name: "X" })).json()) as { proposal: Proposal })
      .proposal;
    const no = await api(t, t.mia, "POST", `/bots/nova/proposals/${a.id}`, { decision: "reject" });
    assert.equal(no.status, 200);
    assert.equal(t.proposals.get(a.id)?.status, "rejected");
    assert.equal(t.bots.get("nova")?.name, "Nova");
    assert.deepEqual(
      t.decided.map((p) => p.status),
      ["rejected"],
    );
    const bad = (
      (await (await api(t, t.bo, "PATCH", "/bots/nova", { provider: "nope" })).json()) as {
        proposal: Proposal;
      }
    ).proposal;
    const failed = await api(t, t.mia, "POST", `/bots/nova/proposals/${bad.id}`, { decision: "approve" });
    assert.equal(failed.status, 400);
    assert.equal(t.proposals.get(bad.id)?.status, "pending");
  });
});

test("membersEditTeamBots lets members edit directly; the bot's owner always does", async () => {
  await withTeam(async (t) => {
    await api(t, t.mia, "POST", "/bots/nova/team", { keepSecrets: true });
    assert.equal((await api(t, t.mia, "PATCH", "/bots/nova", { name: "By Mia" })).status, 200);
    t.auth.setTeamSettings({ membersEditTeamBots: true });
    const res = await api(t, t.bo, "PATCH", "/bots/nova", { name: "By Bo" });
    assert.equal(res.status, 200);
    assert.equal(t.bots.get("nova")?.name, "By Bo");
    // A personal bot is unchanged: a member still can't edit someone's bot.
    t.auth.setTeamSettings({ membersEditTeamBots: false });
    const echo = (await (await api(t, t.mia, "POST", "/bots", { name: "Echo" })).json()) as PublicBot;
    await api(t, t.mia, "PUT", `/bots/${echo.id}/sharing`, { visibility: "team" });
    assert.equal((await api(t, t.bo, "PATCH", `/bots/${echo.id}`, { name: "Mine" })).status, 403);
  });
});

test("keepSecrets may name the secrets to keep; the others leave the bot's scope (#412)", async () => {
  await withTeam(async (t) => {
    t.bots.update("nova", { secretNames: ["API_KEY", "DB_URL", "TOKEN"] });
    const names = await api(t, t.mia, "GET", "/bots/nova/secrets");
    assert.deepEqual(await names.json(), { names: ["API_KEY", "DB_URL", "TOKEN"] });
    for (const keepSecrets of ["API_KEY", [1], null]) {
      assert.equal((await api(t, t.mia, "POST", "/bots/nova/team", { keepSecrets })).status, 400);
    }
    const res = await api(t, t.mia, "POST", "/bots/nova/team", { keepSecrets: ["DB_URL", "NOT_THERE"] });
    assert.equal(res.status, 200);
    assert.deepEqual(t.bots.get("nova")?.secretNames, ["DB_URL"]);
    assert.equal(t.bots.get("nova")?.team, true);
    assert.equal((await api(t, t.bo, "GET", "/bots/nova/secrets")).status, 403, "names are for its owner");
  });
});

test("pinning and hiding a team bot are each person's own and never a proposal (#412)", async () => {
  await withTeam(async (t) => {
    const echo = (await (await api(t, t.mia, "POST", "/bots", { name: "Echo" })).json()) as PublicBot;
    assert.equal((await api(t, t.mia, "POST", `/bots/${echo.id}/team`, { keepSecrets: true })).status, 200);
    const seen = async (who: Signed) =>
      ((await (await api(t, who, "GET", "/bots")).json()) as PublicBot[]).find((b) => b.id === echo.id);

    // Only those fields: applied for Bo alone, no proposal.
    const pin = await api(t, t.bo, "PATCH", `/bots/${echo.id}`, { pinned: true, hidden: true });
    assert.equal(pin.status, 200);
    assert.equal(((await pin.json()) as PublicBot).pinned, true);
    assert.equal(t.proposals.list(echo.id).length, 0);
    assert.equal((await seen(t.bo))?.pinned, true);
    assert.equal((await seen(t.bo))?.hidden, true);
    assert.notEqual((await seen(t.mia))?.pinned, true, "Mia's sidebar is unchanged");
    assert.notEqual((await seen(t.mia))?.hidden, true);
    assert.equal(t.bots.get(echo.id)?.pinned, undefined, "the bot itself is unchanged");
    assert.equal((await api(t, t.bo, "PATCH", `/bots/${echo.id}`, { pinned: "yes" })).status, 400);

    // Mixed: the preference applies, the rest is proposed.
    const mixed = await api(t, t.bo, "PATCH", `/bots/${echo.id}`, { hidden: false, name: "Echo Two" });
    assert.equal(mixed.status, 202);
    const { proposal } = (await mixed.json()) as { proposal: Proposal };
    assert.deepEqual(proposal.change.body, { name: "Echo Two" });
    assert.equal((await seen(t.bo))?.hidden, false);
    assert.equal((await seen(t.bo))?.pinned, true, "what's left out stays");

    // The bot's owner edits directly; their pin is still theirs alone.
    const own = await api(t, t.mia, "PATCH", `/bots/${echo.id}`, { pinned: true, name: "Echo Three" });
    assert.equal(own.status, 200);
    assert.equal(t.bots.get(echo.id)?.name, "Echo Three");
    assert.equal(t.bots.get(echo.id)?.pinned, undefined);
    assert.equal((await seen(t.mia))?.pinned, true);
  });
});
