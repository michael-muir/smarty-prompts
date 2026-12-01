// Tests for the approval policy (#164): which calls run, which ask, and that the tool layer marks every tool.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  connectorTools,
  defaultTools,
  localTools,
  peerTools,
  roomTools,
  routineTools,
  type Tool,
  vaultTools,
} from "../src/tools/index.ts";
import { defaultPolicy } from "../src/tools/policy.ts";
import type { ApprovalRequest, RunCallbacks, RunRequest } from "../src/types.ts";

const tool = (approval: Tool["approval"]): Tool => ({
  spec: { name: "t", description: "", inputSchema: {} },
  approval,
  summarize: () => "Doing t",
  run: async () => ({ ok: true, output: "" }),
});

const call: ApprovalRequest = { tool: "t", summary: "Doing t", input: { a: 1 } };
const req = { signal: new AbortController().signal } as RunRequest;

function callbacks(answer: boolean) {
  const asked: ApprovalRequest[] = [];
  const cb: RunCallbacks = {
    emit: () => {},
    requestApproval: async (r) => {
      asked.push(r);
      return answer ? { allow: true } : { allow: false, reason: "No" };
    },
  };
  return { cb, asked };
}

test("policy: read-only and self-approving tools run without the policy's card", async () => {
  const { cb, asked } = callbacks(false);
  assert.deepEqual(await defaultPolicy().decide(tool("none"), call, req, cb), { allow: true, via: "read-only" });
  assert.deepEqual(await defaultPolicy().decide(tool("self"), call, req, cb), { allow: true, via: "tool" });
  assert.equal(asked.length, 0);
});

test("policy: other tools ask the user, and a denial carries the reason", async () => {
  const yes = callbacks(true);
  assert.deepEqual(await defaultPolicy().decide(tool("ask"), call, req, yes.cb), { allow: true, via: "user" });
  assert.equal(yes.asked.length, 1);
  const no = callbacks(false);
  assert.deepEqual(await defaultPolicy().decide(tool("ask"), call, req, no.cb), { allow: false, reason: "No" });
});

test("policy: a judge can allow; 'ask' or a failing judge falls back to the user's card", async () => {
  const { cb, asked } = callbacks(true);
  assert.deepEqual(await defaultPolicy(async () => "allow").decide(tool("ask"), call, req, cb), {
    allow: true,
    via: "model",
  });
  assert.equal(asked.length, 0);
  await defaultPolicy(async () => "ask").decide(tool("ask"), call, req, cb);
  await defaultPolicy(async () => {
    throw new Error("down");
  }).decide(tool("ask"), call, req, cb);
  assert.equal(asked.length, 2);
});

test("tool layer: tools acting outside the sandbox approve through their own cards", () => {
  const access = {
    tools: [{ name: "c", description: "", inputSchema: {}, app: "A", tool: "x" }],
    call: async () => ({ ok: true, text: "" }),
  };
  const self = [
    ...localTools,
    ...routineTools,
    ...connectorTools(access as never, async () => ({ allow: true })),
    ...vaultTools({} as never, async () => ({ allow: true })),
  ];
  assert.ok(self.every((t) => t.approval === "self"));
  assert.ok([...peerTools, ...roomTools({} as never)].every((t) => t.approval === "none"));
  const byName = new Map(defaultTools().map((t) => [t.spec.name, t.approval]));
  assert.equal(byName.get("read_file"), "none");
  assert.equal(byName.get("write_file"), "ask");
  assert.equal(byName.get("edit_file"), "ask");
  assert.equal(byName.get("shell"), "ask");
});
