// The local executor (#30): a real gateway server and helper in one process. Requests are pulled, acked and answered;
// each kind works; nothing runs without an authorization; workspace paths stay inside it; every request is audited.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BotRegistry } from "../src/bots.ts";
import { LocalFolderComputers } from "../src/computer.ts";
import { Gateway } from "../src/gateway.ts";
import { createHttpServer } from "../src/http.ts";
import { Credentials, MemoryKeyStore } from "../src/keys.ts";
import { AuditLog } from "../src/local/audit.ts";
import { LocalExecutor, NOT_CONNECTED, WENT_OFFLINE } from "../src/local/executor.ts";
import { GrantStore } from "../src/local/grants.ts";
import { LocalHelper } from "../src/local/helper.ts";
import { FakeProvider } from "../src/providers/fake.ts";
import type { ProviderRegistry } from "../src/providers/index.ts";
import { TranscriptStore } from "../src/transcript.ts";
import type { LocalAction, LocalAuthorization, LocalResult, NewLocalRequest, ProviderId } from "../src/types.ts";

const OK: LocalAuthorization = { approval: "card-1" };
const TOKEN = "test-token";

/** A gateway with the local routes, a helper connected to it, and folders for both sides. */
async function setup(t: import("node:test").TestContext, opts: { now?: () => number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "local-test-"));
  const folders = new LocalFolderComputers(dir);
  const local = new LocalExecutor({
    workspaceOf: async (botId) => (await folders.ensure(botId)).workspaceDir,
    pollWaitMs: 300,
  });
  const bots = new BotRegistry(dir, [
    { id: "nova", name: "Nova", provider: "fake", avatar: { shape: "circle", color: "amber" } },
  ]);
  const store = new TranscriptStore(dir);
  const providers: ProviderRegistry = new Map<ProviderId, FakeProvider>([["fake", new FakeProvider(1)]]);
  const server: Server = createHttpServer({
    gateway: new Gateway(bots, store, providers, folders),
    bots,
    store,
    providers,
    credentials: new Credentials(new MemoryKeyStore(), {}),
    token: TOKEN,
    local,
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const home = join(dir, "home");
  mkdirSync(home);
  const opened: string[] = [];
  const helperData = join(dir, "helper");
  const helper = new LocalHelper({
    gatewayUrl: url,
    token: TOKEN,
    dataDir: helperData,
    home,
    opener: async (target) => {
      opened.push(target);
    },
    log: () => {},
    retryMaxMs: 200,
    ...(opts.now ? { now: opts.now } : {}),
  });
  approver = helper;
  t.after(async () => {
    approver = undefined;
    await helper.stop();
    local.stop();
    await new Promise<void>((r) => server.close(() => r()));
    server.closeAllConnections();
    // A killed command (its folder is in here) can take a moment to let go on Windows.
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  const workspace = (await folders.ensure("nova")).workspaceDir;
  const audit = () =>
    existsSync(join(helperData, "local-audit.jsonl"))
      ? readFileSync(join(helperData, "local-audit.jsonl"), "utf8")
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l) as Record<string, unknown>)
      : [];
  return { dir, url, local, helper, home, workspace, opened, audit, helperData };
}

/** The helper the tests' requests are approved with, as the app would approve them on a card (#31). */
let approver: LocalHelper | undefined;

/** Runs a request. One "approved" with OK gets a real approval first, passed to the helper like the app does. */
const run = (local: LocalExecutor, req: NewLocalRequest, onOutput?: (t: string) => void, signal?: AbortSignal) => {
  let sent = req;
  if (approver && req.authorizedBy === OK) {
    const approval = randomUUID();
    approver.approve({ approval, botId: req.botId, action: req });
    sent = { ...req, authorizedBy: { approval } };
  }
  return local.run(sent, { signal: signal ?? AbortSignal.timeout(60_000), ...(onOutput ? { onOutput } : {}) });
};

async function online(local: LocalExecutor) {
  for (let i = 0; i < 100 && !local.status().online; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(local.status().online, true, "the helper connected");
}

/** The audit's lines once the request's end line is in (the helper writes it just after answering). */
async function auditOf(audit: () => Record<string, unknown>[], events: number) {
  for (let i = 0; i < 100 && audit().length < events; i++) await new Promise((r) => setTimeout(r, 20));
  return audit();
}

test("local: with no helper connected, a request fails at once", async (t) => {
  const { local } = await setup(t);
  const r = await run(local, { kind: "exec", command: "echo hi", botId: "nova", authorizedBy: OK });
  assert.deepEqual(r, { ok: false, message: NOT_CONNECTED });
  assert.deepEqual(local.status(), { online: false });
});

test("local: exec streams its output and exit code; the audit has start and end, without the output", async (t) => {
  const { local, helper, audit } = await setup(t);
  helper.start();
  await online(local);
  assert.equal(local.status().machine?.shell !== undefined, true);
  const streamed: string[] = [];
  const r = await run(
    local,
    {
      kind: "exec",
      command: `node -e "console.log('hello from' + ' the host'); process.exit(3)"`,
      botId: "nova",
      authorizedBy: OK,
    },
    (text) => streamed.push(text),
  );
  assert.equal(r.ok, true);
  assert.ok(r.ok && r.exitCode === 3, `exit code: ${JSON.stringify(r)}`);
  assert.match(r.ok ? (r.output ?? "") : "", /hello from the host/);
  assert.match(streamed.join(""), /hello from the host/);
  const lines = await auditOf(audit, 2);
  assert.deepEqual(
    lines.map((l) => [l.event, l.kind, l.outcome]),
    [
      ["start", "exec", undefined],
      ["end", "exec", "done"],
    ],
  );
  assert.match(String((lines[0]?.authorizedBy as { approval?: string } | undefined)?.approval), /^[0-9a-f-]{36}$/);
  assert.equal(lines[1]?.exitCode, 3);
  assert.doesNotMatch(JSON.stringify(lines), /hello from the host/, "no output in the audit");
});

test("local: a request without an approval or grant is refused, and nothing runs", async (t) => {
  const { local, helper, home, audit } = await setup(t);
  helper.start();
  await online(local);
  const marker = join(home, "ran.txt");
  for (const authorizedBy of [undefined, {}, { approval: "" }, { approval: "a", grant: "b" }, { other: "x" }]) {
    const r = await run(local, {
      kind: "exec",
      command: `node -e "require('fs').writeFileSync(${JSON.stringify(marker).replaceAll('"', "'")}, 'x')"`,
      botId: "nova",
      authorizedBy,
    } as unknown as NewLocalRequest);
    assert.equal(r.ok, false);
    assert.ok(!r.ok && r.refused === true, JSON.stringify(r));
  }
  assert.equal(existsSync(marker), false, "nothing ran");
  const lines = await auditOf(audit, 5);
  assert.deepEqual(new Set(lines.map((l) => `${l.event}:${l.outcome}`)), new Set(["end:refused"]));
});

test("local: files move both ways, checked; workspace paths can't leave the workspace", async (t) => {
  const { local, helper, home, workspace, dir } = await setup(t);
  helper.start();
  await online(local);
  writeFileSync(join(home, "notes.txt"), "from the user's computer");
  const up = await run(local, {
    kind: "upload",
    path: "notes.txt",
    to: "in/notes.txt",
    botId: "nova",
    authorizedBy: OK,
  });
  assert.equal(up.ok, true, JSON.stringify(up));
  assert.equal(readFileSync(join(workspace, "in", "notes.txt"), "utf8"), "from the user's computer");

  writeFileSync(join(workspace, "report.md"), "# made by the bot");
  const down = await run(local, {
    kind: "download",
    from: "report.md",
    path: join(home, "Desktop", "report.md"),
    botId: "nova",
    authorizedBy: OK,
  });
  assert.deepEqual(down, { ok: true, bytes: 17 });
  assert.equal(readFileSync(join(home, "Desktop", "report.md"), "utf8"), "# made by the bot");

  // Outside the workspace: up a level, absolute, or through a link the bot made.
  const outside = join(dir, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "secret.txt"), "host only");
  symlinkSync(outside, join(workspace, "link"), "junction");
  for (const to of ["../escape.txt", join(outside, "x.txt"), "link/escape.txt"]) {
    const r = await run(local, { kind: "upload", path: "notes.txt", to, botId: "nova", authorizedBy: OK });
    assert.equal(r.ok, false, `upload to ${to}`);
  }
  for (const from of ["../bots.json", "link/secret.txt"]) {
    const r = await run(local, { kind: "download", from, path: "got.txt", botId: "nova", authorizedBy: OK });
    assert.equal(r.ok, false, `download from ${from}`);
  }
  assert.equal(existsSync(join(outside, "escape.txt")), false);
  assert.equal(existsSync(join(home, "got.txt")), false);
});

test("local: list shows a folder; open hands a file or URL to the default app", async (t) => {
  const { local, helper, home, opened } = await setup(t);
  helper.start();
  await online(local);
  mkdirSync(join(home, "Projects"));
  writeFileSync(join(home, "todo.txt"), "1234");
  const listed = await run(local, {
    kind: "tool",
    name: "list",
    input: { path: "~" },
    botId: "nova",
    authorizedBy: OK,
  });
  assert.ok(listed.ok);
  const entries = (listed.result as { entries: { name: string; type: string; size?: number }[] }).entries;
  assert.deepEqual(entries.map((e) => [e.name, e.type, e.size]).sort(), [
    ["Projects", "folder", undefined],
    ["todo.txt", "file", 4],
  ]);
  assert.equal(
    (await run(local, { kind: "tool", name: "open", input: { path: "todo.txt" }, botId: "nova", authorizedBy: OK })).ok,
    true,
  );
  assert.equal(
    (
      await run(local, {
        kind: "tool",
        name: "open",
        input: { path: "https://example.com" },
        botId: "nova",
        authorizedBy: OK,
      })
    ).ok,
    true,
  );
  const missing = await run(local, {
    kind: "tool",
    name: "open",
    input: { path: "nope.txt" },
    botId: "nova",
    authorizedBy: OK,
  });
  assert.equal(missing.ok, false);
  assert.deepEqual(opened, [join(home, "todo.txt"), "https://example.com"]);
});

test("local: stopping a request stops the command on the user's computer", async (t) => {
  const { local, helper, audit } = await setup(t);
  helper.start();
  await online(local);
  const stop = new AbortController();
  let started = false;
  const running = run(
    local,
    {
      kind: "exec",
      command: `node -e "console.log('started'); setTimeout(() => {}, 60000)"`,
      botId: "nova",
      authorizedBy: OK,
    },
    () => {
      if (!started) {
        started = true;
        stop.abort();
      }
    },
    stop.signal,
  );
  const began = Date.now();
  assert.deepEqual(await running, { ok: false, message: "Stopped." });
  assert.ok(Date.now() - began < 10_000);
  const lines = await auditOf(audit, 2);
  assert.equal(lines[1]?.outcome, "cancelled");
});

test("local: a request not acked is sent again; one computer at a time; a replaced session hears 409", async () => {
  const local = new LocalExecutor({ workspaceOf: async () => tmpdir(), pollWaitMs: 50 });
  const machine = (machineId: string, name: string) => ({
    machineId,
    name,
    platform: "linux",
    shell: "sh",
    localRoot: "/home/u",
    capabilities: [],
  });
  const session = local.hello(machine("m1", "box"));
  assert.ok(session);
  const pending = run(local, { kind: "tool", name: "list", input: { path: "." }, botId: "nova", authorizedBy: OK });
  const first = await local.poll(session, []);
  assert.ok(first !== "gone" && first.length === 1);
  const again = await local.poll(session, []);
  assert.ok(again !== "gone" && again[0]?.id === first[0]?.id, "sent again until acked");
  const id = first[0]?.id ?? "";
  assert.equal(local.respond(session, [{ requestId: id, type: "done", result: { entries: [] } }]), undefined);
  assert.deepEqual(await pending, { ok: true, result: { entries: [] } });
  assert.deepEqual(await local.poll(session, [id]), [], "acked: not sent again");

  // Another computer is refused while this one is online; the same one coming back replaces its session.
  assert.equal(local.hello(machine("m2", "other")), undefined);
  assert.equal(local.status().machine?.name, "box");
  const back = local.hello(machine("m1", "box"));
  assert.ok(back && back !== session);
  assert.equal(await local.poll(session, []), "gone");
  assert.equal(local.respond(session, []), "gone");
  // Once it says bye, another computer may connect.
  local.bye(back);
  assert.ok(local.hello(machine("m2", "other")));
  assert.equal(local.status().machine?.name, "other");
  local.stop();
});

test("local: the helper says hello again after its session is replaced", async (t) => {
  const { local, helper, dir } = await setup(t);
  helper.start();
  await online(local);
  const machineId = readFileSync(join(dir, "helper", "machine-id"), "utf8").trim();
  // The same machine's id, as a restarted helper would bring: it takes the session over.
  assert.ok(local.hello({ machineId, name: "impostor", platform: "x", shell: "x", localRoot: "/", capabilities: [] }));
  for (let i = 0; i < 200 && local.status().machine?.name === "impostor"; i++) {
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.notEqual(local.status().machine?.name, "impostor", "the helper came back");
  assert.equal(local.status().online, true);
});

test("local: a helper that stops polling goes offline, and its requests fail", async () => {
  let clock = 0;
  const local = new LocalExecutor({ workspaceOf: async () => tmpdir(), now: () => clock, offlineAfterMs: 45_000 });
  const session = local.hello({
    machineId: "m",
    name: "n",
    platform: "p",
    shell: "s",
    localRoot: "/",
    capabilities: [],
  });
  assert.ok(session);
  const pending = run(local, { kind: "exec", command: "x", botId: "nova", authorizedBy: OK });
  await local.poll(session, []);
  clock += 46_000;
  local.sweep();
  assert.deepEqual(await pending, { ok: false, message: WENT_OFFLINE });
  assert.deepEqual(local.status(), { online: false });
  local.stop();
});

test("local: the audit log rolls at its limit, keeping one old file", () => {
  const dir = mkdtempSync(join(tmpdir(), "audit-test-"));
  try {
    const log = new AuditLog(dir, { maxBytes: 300 });
    for (let i = 0; i < 10; i++) {
      assert.equal(
        log.write({ event: "start", id: `r${i}`, botId: "nova", kind: "exec", detail: {}, authorizedBy: OK }),
        true,
      );
    }
    assert.ok(existsSync(join(dir, "local-audit.1.jsonl")));
    assert.ok(readFileSync(join(dir, "local-audit.jsonl"), "utf8").length <= 300 + 200);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("local: a stop while a request is prepared, or before its upload lands, leaves nothing behind", async () => {
  const dir = mkdtempSync(join(tmpdir(), "local-stop-"));
  const local = new LocalExecutor({ workspaceOf: async () => dir, pollWaitMs: 20 });
  try {
    const session = local.hello({
      machineId: "m",
      name: "n",
      platform: "p",
      shell: "s",
      localRoot: "/",
      capabilities: [],
    });
    assert.ok(session);
    writeFileSync(join(dir, "big.bin"), Buffer.alloc(1024 * 1024));

    // Stopped while the download's file is checked and hashed: never sent.
    const stop = new AbortController();
    const download = run(
      local,
      { kind: "download", from: "big.bin", path: "x", botId: "nova", authorizedBy: OK },
      undefined,
      stop.signal,
    );
    stop.abort();
    assert.deepEqual(await download, { ok: false, message: "Stopped." });
    assert.deepEqual(await local.poll(session, []), [], "nothing was queued");

    // Stopped after the helper took the upload: its bytes don't land, and no folder is made for them.
    const stopUp = new AbortController();
    const upload = run(
      local,
      { kind: "upload", path: "a.txt", to: "new/a.txt", botId: "nova", authorizedBy: OK },
      undefined,
      stopUp.signal,
    );
    const got = await local.poll(session, []);
    assert.ok(got !== "gone" && got[0]?.kind === "upload");
    assert.equal(existsSync(join(dir, "new")), false, "no folder before the bytes come");
    stopUp.abort();
    assert.deepEqual(await upload, { ok: false, message: "Stopped." });
    const { Readable } = await import("node:stream");
    await assert.rejects(local.receiveUpload(session, got[0]?.id ?? "", Readable.from([Buffer.from("late")])));
    assert.equal(existsSync(join(dir, "new", "a.txt")), false);
  } finally {
    local.stop();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("local: only a real approval or a live grant runs a request; revoking applies to the next one", async (t) => {
  let clock = 1_000_000;
  const { local, helper, home, helperData } = await setup(t, { now: () => clock });
  helper.start();
  await online(local);
  const marker = join(home, "ran.txt");
  const action = {
    kind: "exec" as const,
    command: `node -e "require('fs').appendFileSync(${JSON.stringify(marker).replaceAll('"', "'")}, 'x')"`,
  };
  const ran = () => (existsSync(marker) ? readFileSync(marker, "utf8").length : 0);
  const send = (authorizedBy: LocalAuthorization, botId = "nova", a: NewLocalRequest | LocalAction = action) =>
    local.run({ ...(a as LocalAction), botId, authorizedBy } as NewLocalRequest, {
      signal: AbortSignal.timeout(30_000),
    });
  const refused = async (r: Promise<LocalResult>, why: string) => {
    const got = await r;
    assert.ok(!got.ok && got.refused === true, `${why}: ${JSON.stringify(got)}`);
  };

  // Approvals: unknown, for another bot, for another action, too old, and used twice.
  await refused(send({ approval: "never-given" }), "unknown approval");
  helper.approve({ approval: "a1", botId: "other", action });
  await refused(send({ approval: "a1" }), "another bot's");
  helper.approve({ approval: "a2", botId: "nova", action: { kind: "exec", command: "echo something else" } });
  await refused(send({ approval: "a2" }), "another action's");
  helper.approve({ approval: "a3", botId: "nova", action });
  clock += 11 * 60_000;
  await refused(send({ approval: "a3" }), "too old");
  assert.equal(ran(), 0, "nothing ran");
  helper.approve({ approval: "a4", botId: "nova", action });
  assert.equal((await send({ approval: "a4" })).ok, true, "a real approval runs it");
  assert.equal(ran(), 1);
  await refused(send({ approval: "a4" }), "used twice");

  // Grants: an unknown one; a live one runs; once removed, the same grant is refused.
  const grants = new GrantStore(helperData);
  await refused(send({ grant: "made-up" }), "unknown grant");
  const rule = grants.add({ botId: "nova", kind: "exec", match: "node *", decision: "allow" });
  assert.equal((await send({ grant: rule.id })).ok, true, "a live grant runs it");
  assert.equal(ran(), 2);
  grants.remove(rule.id);
  await refused(send({ grant: rule.id }), "revoked");

  // "Never" and "off" beat an approval.
  grants.add({ botId: "*", kind: "exec", match: "node *", decision: "refused" });
  helper.approve({ approval: "a5", botId: "nova", action });
  await refused(send({ approval: "a5" }), "a never rule");
  const never = grants.read().rules[0]?.id ?? "";
  grants.remove(never);
  grants.setExecution("off");
  helper.approve({ approval: "a6", botId: "nova", action });
  await refused(send({ approval: "a6" }), "turned off");
  assert.equal(ran(), 2, "nothing more ran");
});
