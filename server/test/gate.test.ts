// The way in to the user's computer (#31): the computer's rules are asked first; "ask" shows an approval card, and
// only an allow sends the request, naming the card; a standing grant skips the card; "never" and "off" refuse.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { LocalExecutor, NOT_CONNECTED } from "../src/local/executor.ts";
import { LOCAL_TOOL, LocalGate, NOT_ALLOWED, TURNED_OFF } from "../src/local/gate.ts";
import { GrantStore } from "../src/local/grants.ts";
import { LocalHelper } from "../src/local/helper.ts";
import type { ApprovalDecision, ApprovalRequest, LocalAction } from "../src/types.ts";

const ACTION: LocalAction = { kind: "exec", command: `node -e "console.log('on the host')"` };

/** An executor with a helper connected in process (no HTTP: the helper's fetch calls the executor directly). */
async function connected(t: import("node:test").TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "gate-test-"));
  const local = new LocalExecutor({ workspaceOf: async () => dir, pollWaitMs: 50 });
  const routes: Record<string, (b: Record<string, unknown>) => unknown> = {
    "/local/hello": (b) => ({ session: local.hello(b as never) }),
    "/local/poll": async (b) => {
      const got = await local.poll(String(b.session), b.ack as string[]);
      return got === "gone" ? "gone" : { requests: got };
    },
    "/local/respond": (b) => local.respond(String(b.session), b.frames as never) ?? {},
    "/local/bye": (b) => {
      local.bye(String(b.session));
      return {};
    },
  };
  const fakeFetch = (async (url: string, init?: RequestInit) => {
    const route = routes[new URL(url).pathname];
    if (!route) return new Response("{}", { status: 404 });
    const out = await route(JSON.parse(String(init?.body ?? "{}")));
    return out === "gone" ? new Response("{}", { status: 409 }) : Response.json(out);
  }) as typeof fetch;
  const helperData = join(dir, "helper");
  const helper = new LocalHelper({
    gatewayUrl: "http://gateway",
    dataDir: helperData,
    fetch: fakeFetch,
    log: () => {},
  });
  helper.start();
  for (let i = 0; i < 100 && !local.status().online; i++) await new Promise((r) => setTimeout(r, 10));
  t.after(async () => {
    await helper.stop();
    local.stop();
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  return { local, helper, gate: new LocalGate(local), grants: new GrantStore(helperData) };
}

test("gate: 'ask' shows a card; Allow runs it under the card's id, and the app's word reaches the helper", async (t) => {
  const { gate, helper } = await connected(t);
  const cards: ApprovalRequest[] = [];
  const r = await gate.act("nova", ACTION, {
    signal: AbortSignal.timeout(30_000),
    requestApproval: async (card): Promise<ApprovalDecision> => {
      cards.push(card);
      // What the app does when the user allows it: tell the helper, then answer the card.
      helper.approve({ approval: "card-7", botId: "nova", action: ACTION });
      return { allow: true, cardId: "card-7" };
    },
  });
  assert.equal(cards.length, 1);
  assert.equal(cards[0]?.tool, LOCAL_TOOL);
  assert.match(cards[0]?.summary ?? "", /^Run on .+: node -e/);
  assert.deepEqual((cards[0]?.input as { local?: unknown } | undefined)?.local, ACTION);
  assert.ok(r.ok, JSON.stringify(r));
  assert.match(r.ok ? (r.output ?? "") : "", /on the host/);
});

test("gate: Deny refuses with the user's reason, and nothing is sent", async (t) => {
  const { gate } = await connected(t);
  const r = await gate.act("nova", ACTION, {
    signal: AbortSignal.timeout(30_000),
    requestApproval: async () => ({ allow: false, reason: "Not now." }),
  });
  assert.deepEqual(r, { ok: false, refused: true, message: "Not now." });
});

test("gate: a standing grant skips the card; never and off refuse without one", async (t) => {
  const { gate, grants } = await connected(t);
  const noCard = async (): Promise<ApprovalDecision> => {
    throw new Error("no card should be shown");
  };
  const allow = grants.add({ botId: "nova", kind: "exec", match: "node *", decision: "allow" });
  const ran = await gate.act("nova", ACTION, { signal: AbortSignal.timeout(30_000), requestApproval: noCard });
  assert.ok(ran.ok, JSON.stringify(ran));

  grants.add({ botId: "*", kind: "exec", match: "node *", decision: "refused" });
  assert.deepEqual(await gate.act("nova", ACTION, { signal: AbortSignal.timeout(30_000), requestApproval: noCard }), {
    ok: false,
    refused: true,
    message: NOT_ALLOWED,
  });
  grants.remove(allow.id);
  grants.setExecution("off");
  assert.deepEqual(await gate.act("nova", ACTION, { signal: AbortSignal.timeout(30_000), requestApproval: noCard }), {
    ok: false,
    refused: true,
    message: TURNED_OFF,
  });
});

test("gate: with no computer connected, it says so and shows no card", async () => {
  const gate = new LocalGate(new LocalExecutor({ workspaceOf: async () => tmpdir() }));
  const r = await gate.act("nova", ACTION, {
    signal: AbortSignal.timeout(5_000),
    requestApproval: async () => {
      throw new Error("no card");
    },
  });
  assert.deepEqual(r, { ok: false, message: NOT_CONNECTED });
});

test("gate: a check the computer can't answer says why, not that it isn't connected", async (t) => {
  const { gate } = await connected(t);
  const broken = { kind: "tool", name: "open" } as unknown as LocalAction;
  const r = await gate.act("nova", broken, {
    signal: AbortSignal.timeout(30_000),
    requestApproval: async () => {
      throw new Error("no card");
    },
  });
  assert.deepEqual(r, { ok: false, message: "That isn't an action." });
});

test("gate: a run stopped while its card waits reads as stopped, not as the user refusing", async (t) => {
  const { gate } = await connected(t);
  const stop = new AbortController();
  const r = await gate.act("nova", ACTION, {
    signal: stop.signal,
    requestApproval: async () => {
      stop.abort();
      return { allow: false, reason: "The run was stopped." };
    },
  });
  assert.deepEqual(r, { ok: false, message: "Stopped." });
});
