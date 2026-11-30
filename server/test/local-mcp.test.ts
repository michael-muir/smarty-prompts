// The MCP server for the tools on the user's computer (#114): what it answers, the per-run HTTP route only the run's
// token opens, and the relay through the bot's container (run here with a stand-in for the container CLI).
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { type McpTools, mcpAnswer } from "../src/local/mcp.ts";
import { containerRoute, httpRoute } from "../src/local/mcp-route.ts";
import type { SandboxRef } from "../src/types.ts";

const dirs: string[] = [];
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

function fakeTools() {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const tools: McpTools = {
    list: () => [{ name: "computer_list", description: "List a folder.", inputSchema: { type: "object" } }],
    call: async (name, args) => {
      calls.push({ name, args });
      return args.path === "nope" ? { ok: false, text: "Not allowed: no." } : { ok: true, text: `listed ${args.path}` };
    },
  };
  return { tools, calls };
}

test("local MCP: initialize, tools/list and tools/call; notifications get no answer", async () => {
  const { tools, calls } = fakeTools();
  const init = await mcpAnswer(
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } },
    tools,
  );
  assert.deepEqual(
    init && "result" in init ? (init.result as { protocolVersion: string }).protocolVersion : "",
    "2025-03-26",
  );
  const odd = await mcpAnswer(
    { jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "1999" } },
    tools,
  );
  assert.equal(odd && "result" in odd ? (odd.result as { protocolVersion: string }).protocolVersion : "", "2025-06-18");
  assert.equal(await mcpAnswer({ jsonrpc: "2.0", method: "notifications/initialized" }, tools), undefined);
  assert.equal(await mcpAnswer("junk", tools), undefined);

  const list = await mcpAnswer({ jsonrpc: "2.0", id: 3, method: "tools/list" }, tools);
  assert.deepEqual(list && "result" in list ? list.result : undefined, { tools: tools.list() });

  const call = await mcpAnswer(
    { jsonrpc: "2.0", id: "c", method: "tools/call", params: { name: "computer_list", arguments: { path: "~/x" } } },
    tools,
  );
  assert.deepEqual(call, {
    jsonrpc: "2.0",
    id: "c",
    result: { content: [{ type: "text", text: "listed ~/x" }], isError: false },
  });
  const refused = await mcpAnswer(
    { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "computer_list", arguments: { path: "nope" } } },
    tools,
  );
  assert.equal(refused && "result" in refused ? (refused.result as { isError: boolean }).isError : false, true);
  assert.deepEqual(calls, [
    { name: "computer_list", args: { path: "~/x" } },
    { name: "computer_list", args: { path: "nope" } },
  ]);

  const unknown = await mcpAnswer({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "rm_rf" } }, tools);
  assert.equal(unknown && "error" in unknown ? unknown.error.code : 0, -32602);
  const other = await mcpAnswer({ jsonrpc: "2.0", id: 6, method: "resources/list" }, tools);
  assert.equal(other && "error" in other ? other.error.code : 0, -32601);
});

test("local MCP over HTTP: only the run's token gets in, and the route ends with the run", async () => {
  const { tools, calls } = fakeTools();
  const route = await httpRoute(tools);
  assert.ok("url" in route.server && route.server.url.startsWith("http://127.0.0.1:"));
  const url = "url" in route.server ? route.server.url : "";
  const auth = "headers" in route.server ? (route.server.headers[0]?.value ?? "") : "";
  assert.equal(route.server.name, "smartyprompts");
  const post = (body: unknown, headers: Record<string, string> = { authorization: auth }) =>
    fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  const listing = { jsonrpc: "2.0", id: 1, method: "tools/list" };
  try {
    assert.equal((await post(listing, {})).status, 401, "no token");
    assert.equal((await post(listing, { authorization: `${auth}x` })).status, 401, "a wrong token");
    assert.equal((await post(listing, { authorization: auth, origin: "https://example.com" })).status, 403);
    assert.equal((await fetch(url, { headers: { authorization: auth } })).status, 405);

    const res = await post(listing);
    assert.equal(res.status, 200);
    assert.deepEqual(((await res.json()) as { result: unknown }).result, { tools: tools.list() });
    assert.equal((await post({ jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
    const batch = await post([
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "computer_list", arguments: { path: "D:/" } } },
    ]);
    assert.deepEqual(
      ((await batch.json()) as { id: number }[]).map((a) => a.id),
      [9],
    );
    assert.deepEqual(calls, [{ name: "computer_list", args: { path: "D:/" } }]);
    const bad = await fetch(url, { method: "POST", headers: { authorization: auth }, body: "{" });
    assert.equal(bad.status, 400);
  } finally {
    route.close();
  }
  await assert.rejects(post(listing), "closed with the run");
});

/** Python with Unix sockets, as the container has: not on Windows. */
const python = (() => {
  if (process.platform === "win32") return undefined;
  try {
    execFileSync("python3", ["-c", "import socket; socket.AF_UNIX"], { stdio: "ignore" });
    return "python3";
  } catch {
    return undefined;
  }
})();

test("local MCP relay: Cursor's command in the container reaches the tools with the run's token", {
  skip: !python,
}, async () => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-relay-"));
  dirs.push(dir);
  // Stands in for `podman exec`: drops the exec flags and runs the command here, with the variables it names.
  const fake = join(dir, "fake-cli.mjs");
  writeFileSync(
    fake,
    `import { spawn } from "node:child_process";
const a = process.argv.slice(2);
if (a[0] !== "exec" || a[1] !== "-i") process.exit(0);
let i = 4;
while (a[i] === "-e") i += 2;
const child = spawn(a[i + 1], a.slice(i + 2), { stdio: "inherit" });
child.on("exit", (code) => process.exit(code ?? 1));
`,
  );
  const ref: SandboxRef = { cli: process.execPath, cliArgs: [fake], container: "c", home: dir, shell: "bash" };
  const { tools, calls } = fakeTools();
  const route = await containerRoute(ref, tools, new AbortController().signal);
  try {
    assert.ok("command" in route.server);
    if (!("command" in route.server)) return;
    const { command, args, env } = route.server;
    assert.equal(command, "python3");
    const token = env.find((e) => e.name === "SP_MCP_TOKEN")?.value ?? "";
    assert.ok(token.length >= 32);

    const ask = (withToken: string) =>
      new Promise<string>((resolve) => {
        const child = spawn(command, args, { env: { ...process.env, SP_MCP_TOKEN: withToken } });
        let out = "";
        child.stdout.on("data", (d) => {
          out += String(d);
          if (out.includes("\n")) child.stdin.end();
        });
        child.on("exit", () => resolve(out));
        child.stdin.write(
          `${JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "computer_list", arguments: { path: "/srv" } } })}\n`,
        );
        setTimeout(() => {
          child.stdin.end();
          child.kill();
        }, 5000);
      });

    assert.equal(await ask("wrong"), "", "a wrong token is cut off");
    const answer = JSON.parse((await ask(token)).trim()) as { id: number; result: { content: { text: string }[] } };
    assert.equal(answer.id, 7);
    assert.equal(answer.result.content[0]?.text, "listed /srv");
    assert.deepEqual(calls, [{ name: "computer_list", args: { path: "/srv" } }]);
  } finally {
    route.close();
  }
});
