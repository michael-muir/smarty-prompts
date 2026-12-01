// The workspace store (#168): moving bots' files to DATA_DIR/workspaces, syncing a sandbox that keeps its own copy,
// and switching provider without losing files. Offline: fake providers over folders on this computer.
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { after, test } from "node:test";
import { LocalFolderComputers } from "../src/computer.ts";
import { hostFolderFiles } from "../src/sandbox/docker.ts";
import type { SandboxHandle, SandboxProvider } from "../src/sandbox/types.ts";
import { switchProvider, WorkspaceStore, WorkspaceSync } from "../src/sandbox/workspaces.ts";

const TMP = mkdtempSync(join(tmpdir(), "workspaces-test-"));
after(() => rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
let n = 0;
const fresh = () => join(TMP, `d${++n}`);
const live = () => new AbortController().signal;

function tree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, e.name);
      if (e.isDirectory()) walk(full);
      else out[relative(dir, full).split("\\").join("/")] = readFileSync(full, "utf8");
    }
  };
  if (existsSync(dir)) walk(dir);
  return out;
}

function write(dir: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) {
    const full = join(dir, ...rel.split("/"));
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, text);
  }
}

/**
 * A provider over folders. `copying`: it keeps its own copy of each workspace (as a remote sandbox does); otherwise it
 * works in the store itself (as the docker provider's bind mount does).
 */
function folderProvider(store: WorkspaceStore, root: string, copying: boolean) {
  const stopped: string[] = [];
  const provider: SandboxProvider = {
    id: copying ? "e2b" : "docker",
    files: hostFolderFiles,
    async ensure(botId) {
      const workspaceDir = copying ? join(root, botId) : store.dirOf(botId);
      mkdirSync(workspaceDir, { recursive: true });
      return { botId, provider: provider.id, home: "/home/box", workspaceDir };
    },
    async stop(h) {
      stopped.push(h.botId);
    },
    async destroy(h) {
      rmSync(h.workspaceDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
    exec: () => Promise.reject(new Error("not used")),
  };
  return { provider, stopped };
}

test("workspaces: a bot's files move to the store; the old folder is renamed until the move is confirmed", async () => {
  const data = fresh();
  const files = { "notes.txt": "hello", "src/app.ts": "export {};", "agent-data/workflows/w.md": "# w" };
  write(join(data, "bots", "nova", "computer"), files);
  const store = new WorkspaceStore(data, { now: () => new Date("2026-12-01T10:00:00Z") });

  const report = await store.migrate(["nova", "empty"], live());
  assert.deepEqual(report, { moved: ["nova"], failed: [] });
  assert.deepEqual(tree(store.dirOf("nova")), files);
  assert.ok(!existsSync(join(data, "bots", "nova", "computer")));
  const kept = join(data, "bots", "nova", "computer.moved-2026-12-01");
  assert.deepEqual(tree(kept), files, "the old folder is kept, renamed");
  assert.deepEqual(store.pendingMoves(), [{ botId: "nova", oldDir: resolve(kept) }]);
  assert.equal(new LocalFolderComputers(data).folderOf("nova"), store.dirOf("nova"), "computers use the store");

  // Nothing to do a second time.
  assert.deepEqual(await store.migrate(["nova"], live()), { moved: [], failed: [] });

  await store.confirmMove("nova");
  assert.ok(!existsSync(kept));
  assert.deepEqual(store.pendingMoves(), []);
  assert.deepEqual(tree(store.dirOf("nova")), files);
});

test("workspaces: a copy cut short is redone; a copy that differs keeps the old folder in use", async () => {
  const data = fresh();
  write(join(data, "bots", "a", "computer"), { "x.txt": "x" });
  write(join(data, "bots", "b", "computer"), { "y.txt": "y" });
  // A crash left half a copy of a's files.
  write(join(data, "workspaces", "a.moving"), { "half.txt": "?" });

  const bad = new WorkspaceStore(data, {
    copy: async (from, to) => {
      cpSync(from, to, { recursive: true });
      if (from.includes(`${join("bots", "b")}`)) writeFileSync(join(to, "y.txt"), "changed on the way");
    },
  });
  const warn = console.warn;
  console.warn = () => {};
  try {
    const report = await bad.migrate(["a", "b"], live());
    assert.deepEqual(report.moved, ["a"]);
    assert.equal(report.failed[0]?.botId, "b");
    assert.match(report.failed[0]?.why ?? "", /differs at y\.txt/);
  } finally {
    console.warn = warn;
  }
  assert.deepEqual(tree(bad.dirOf("a")), { "x.txt": "x" }, "the half copy was thrown away");
  assert.ok(!existsSync(join(data, "workspaces", "b")) && !existsSync(join(data, "workspaces", "b.moving")));
  assert.equal(new LocalFolderComputers(data).folderOf("b"), resolve(data, "bots", "b", "computer"), "b stays put");

  // Next start, with a good copy, b moves.
  assert.deepEqual((await new WorkspaceStore(data).migrate(["b"], live())).moved, ["b"]);
});

test("workspaces: a copying sandbox gets the files on ensure and gives them back on stop and on the timer", async () => {
  const data = fresh();
  const store = new WorkspaceStore(data);
  write(store.dirOf("nova"), { "a.txt": "from the store" });
  const { provider, stopped } = folderProvider(store, fresh(), true);
  const sync = new WorkspaceSync(store, provider, { everyMs: 50 });
  try {
    const h: SandboxHandle = await sync.ensure("nova", live());
    assert.deepEqual(tree(h.workspaceDir), { "a.txt": "from the store" });

    write(h.workspaceDir, { "b.txt": "made in the sandbox" });
    for (let i = 0; i < 40 && !existsSync(join(store.dirOf("nova"), "b.txt")); i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(readFileSync(join(store.dirOf("nova"), "b.txt"), "utf8"), "made in the sandbox", "the timer saved it");

    write(h.workspaceDir, { "c.txt": "last" });
    await sync.stop(h, live());
    assert.deepEqual(stopped, ["nova"]);
    assert.deepEqual(Object.keys(tree(store.dirOf("nova"))).sort(), ["a.txt", "b.txt", "c.txt"]);
    assert.ok(!existsSync(`${store.dirOf("nova")}.incoming`) && !existsSync(`${store.dirOf("nova")}.old`));
  } finally {
    sync.close();
  }
});

test("workspaces: switching provider keeps the files, both ways", async () => {
  const data = fresh();
  const store = new WorkspaceStore(data);
  const mounted = folderProvider(store, "", false);
  const remote = folderProvider(store, fresh(), true);
  const first = await mounted.provider.ensure("nova", live());
  write(first.workspaceDir, { "work/plan.md": "step 1" });

  const there = await switchProvider("nova", mounted.provider, remote.provider, store, live());
  assert.notEqual(there.workspaceDir, store.dirOf("nova"));
  assert.deepEqual(tree(there.workspaceDir), { "work/plan.md": "step 1" });
  assert.deepEqual(mounted.stopped, ["nova"]);

  write(there.workspaceDir, { "work/plan.md": "step 2" });
  const back = await switchProvider("nova", remote.provider, mounted.provider, store, live());
  assert.deepEqual(tree(back.workspaceDir), { "work/plan.md": "step 2" });
  assert.deepEqual(remote.stopped, ["nova"]);
});
