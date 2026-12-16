// Team bot edits (#402): a 202 {proposal} answer is thrown as the "proposed" note; other 202 answers are results.
import assert from "node:assert/strict";
import { test } from "node:test";
import { GatewayClient, GatewayError, PROPOSED } from "../src/gateway-client.ts";

const answering = (status: number, body: unknown) =>
  new GatewayClient({
    baseUrl: "http://gateway.test",
    fetch: async () => new Response(JSON.stringify(body), { status }),
  });

test("a 202 proposal is thrown as the note, so no edit reads as made", async () => {
  const client = answering(202, { proposal: { id: "p1", status: "pending" } });
  await assert.rejects(
    client.updateBot("nova", { name: "Nova 2" }),
    (err: unknown) => err instanceof GatewayError && err.status === 202 && err.message === PROPOSED,
  );
});

test("other 202 answers stay results", async () => {
  const client = answering(202, { ok: true });
  assert.deepEqual(await client.listProposals("nova"), { ok: true });
});

test("team bot calls send what the gateway expects", async () => {
  const seen: { method: string; url: string; body: unknown }[] = [];
  const client = new GatewayClient({
    baseUrl: "http://gateway.test",
    fetch: async (url, init) => {
      seen.push({
        method: init?.method ?? "GET",
        url: String(url),
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return new Response(JSON.stringify({ memories: [] }), { status: 200 });
    },
  });
  await client.addBotToTeam("nova", false);
  await client.addBotToTeam("nova", ["API_KEY"]);
  await client.inviteLink("inv-1");
  await client.botSecretNames("nova");
  await client.decideProposal("nova", "p1", "approve");
  await client.promoteMemories("nova", ["m1"]);
  await client.teamMemories("nova");
  await client.demoteMemories("nova", ["m1"]);
  assert.deepEqual(
    seen.map((s) => [s.method, s.url.replace("http://gateway.test", ""), s.body]),
    [
      ["POST", "/bots/nova/team", { keepSecrets: false }],
      ["POST", "/bots/nova/team", { keepSecrets: ["API_KEY"] }],
      ["POST", "/team/invites/inv-1/link", {}],
      ["GET", "/bots/nova/secrets", undefined],
      ["POST", "/bots/nova/proposals/p1", { decision: "approve" }],
      ["POST", "/bots/nova/memory/promote", { factIds: ["m1"] }],
      ["GET", "/bots/nova/memory?scope=team", undefined],
      ["POST", "/bots/nova/memory/demote", { factIds: ["m1"] }],
    ],
  );
});
