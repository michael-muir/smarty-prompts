// Sandbox contract: the rules every SandboxProvider must follow, as a reusable node:test suite (#166, FR-SB-3).
//
// A provider's test file calls describeSandboxContract() with a harness: the provider, and commands written for its
// sandbox (a real Linux sandbox runs sh; a scripted runtime may not).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { ExecSink, SandboxProvider } from "../../src/sandbox/types.ts";

export interface SandboxHarness {
  provider: SandboxProvider;
  /** A command that prints `out` to stdout and `err` to stderr, then exits with `code`. */
  print(out: string, err: string, code: number): string[];
  /** A command that runs for a long time (well over the stop limit). */
  sleep(): string[];
  /** A fresh bot id for each test, so tests don't share a computer. */
  botId(name: string): string;
  /** Per-test time limit: a real runtime's first image build is slow. */
  timeoutMs?: number;
}

/** How long a command may take to end after its abort or timeout. */
export const STOP_LIMIT_MS = 5000;

const live = () => new AbortController().signal;

function collector(): ExecSink & { out: string; err: string } {
  const c = {
    out: "",
    err: "",
    stdout: (chunk: string) => {
      c.out += chunk;
    },
    stderr: (chunk: string) => {
      c.err += chunk;
    },
  };
  return c;
}

export function describeSandboxContract(name: string, harness: SandboxHarness): void {
  const { provider } = harness;
  const opts = { timeout: harness.timeoutMs ?? 30_000 };
  const bytes = (s: string) => new TextEncoder().encode(s);
  const text = (b: Uint8Array) => new TextDecoder().decode(b);

  describe(`sandbox contract: ${name}`, () => {
    test("ensure makes the computer, and again reconnects to the same one", opts, async () => {
      const bot = harness.botId("same");
      const a = await provider.ensure(bot, live());
      try {
        assert.equal(a.botId, bot);
        assert.equal(a.provider, provider.id);
        await provider.files.write(a, "mark.txt", bytes("here"), live());
        const b = await provider.ensure(bot, live());
        assert.equal(b.home, a.home);
        assert.equal(text(await provider.files.read(b, "mark.txt", live())), "here");
      } finally {
        await provider.destroy(a, live());
      }
    });

    test("exec streams stdout and stderr and reports the exit code", opts, async () => {
      const h = await provider.ensure(harness.botId("exec"), live());
      try {
        const ok = collector();
        assert.deepEqual(await provider.exec(h, { argv: harness.print("hello", "warn", 0) }, ok, live()), {
          exitCode: 0,
          timedOut: false,
          aborted: false,
        });
        assert.equal(ok.out, "hello");
        assert.equal(ok.err, "warn");
        const failed = await provider.exec(h, { argv: harness.print("", "", 3) }, collector(), live());
        assert.equal(failed.exitCode, 3);
      } finally {
        await provider.destroy(h, live());
      }
    });

    test("an aborted or timed-out command ends promptly", opts, async () => {
      const h = await provider.ensure(harness.botId("stop"), live());
      try {
        const ctl = new AbortController();
        const started = Date.now();
        setTimeout(() => ctl.abort(), 300);
        const r = await provider.exec(h, { argv: harness.sleep() }, collector(), ctl.signal);
        assert.deepEqual(r, { exitCode: null, timedOut: false, aborted: true });
        assert.ok(Date.now() - started < 300 + STOP_LIMIT_MS, "stopped promptly");

        const already = new AbortController();
        already.abort();
        assert.equal(
          (await provider.exec(h, { argv: harness.print("x", "", 0) }, collector(), already.signal)).aborted,
          true,
        );

        const t = await provider.exec(h, { argv: harness.sleep(), timeoutMs: 300 }, collector(), live());
        assert.deepEqual(t, { exitCode: null, timedOut: true, aborted: false });
      } finally {
        await provider.destroy(h, live());
      }
    });

    test("files round-trip, list, and stay inside the workspace", opts, async () => {
      const h = await provider.ensure(harness.botId("files"), live());
      try {
        await provider.files.write(h, "notes/a.txt", bytes("alpha"), live());
        await provider.files.write(h, "b.txt", bytes("bravo!"), live());
        assert.equal(text(await provider.files.read(h, "notes/a.txt", live())), "alpha");
        const top = await provider.files.list(h, "", live());
        assert.deepEqual(
          top.filter((e) => e.name === "b.txt" || e.name === "notes"),
          [
            { name: "b.txt", kind: "file", size: 6 },
            { name: "notes", kind: "dir", size: 0 },
          ],
        );
        for (const bad of ["../outside.txt", "notes/../../x", "/etc/passwd"]) {
          await assert.rejects(provider.files.read(h, bad, live()), /inside the workspace/, bad);
          await assert.rejects(provider.files.write(h, bad, bytes("no"), live()), /inside the workspace/, bad);
        }
        const stopped = new AbortController();
        stopped.abort();
        await assert.rejects(provider.files.read(h, "b.txt", stopped.signal));
      } finally {
        await provider.destroy(h, live());
      }
    });

    test("a workspace exported from one bot imports into another", opts, async () => {
      const dir = mkdtempSync(join(tmpdir(), "sandbox-contract-"));
      const from = await provider.ensure(harness.botId("from"), live());
      const to = await provider.ensure(harness.botId("to"), live());
      try {
        await provider.files.write(from, "src/main.txt", bytes("carried"), live());
        await provider.files.exportWorkspace(from, join(dir, "out"), live());
        assert.equal(readFileSync(join(dir, "out", "src", "main.txt"), "utf8"), "carried");

        mkdirSync(join(dir, "out", "extra"), { recursive: true });
        writeFileSync(join(dir, "out", "extra", "x.txt"), "added");
        await provider.files.importWorkspace(to, join(dir, "out"), live());
        assert.equal(text(await provider.files.read(to, "src/main.txt", live())), "carried");
        assert.equal(text(await provider.files.read(to, "extra/x.txt", live())), "added");
      } finally {
        await provider.destroy(from, live());
        await provider.destroy(to, live());
        rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      }
    });

    test("stop keeps the workspace; ensure wakes it; destroy removes it", opts, async () => {
      const bot = harness.botId("life");
      const h = await provider.ensure(bot, live());
      let destroyed = false;
      try {
        await provider.files.write(h, "kept.txt", bytes("kept"), live());
        await provider.stop(h, live());
        const again = await provider.ensure(bot, live());
        assert.equal(text(await provider.files.read(again, "kept.txt", live())), "kept");
        const r = await provider.exec(again, { argv: harness.print("awake", "", 0) }, collector(), live());
        assert.equal(r.exitCode, 0, "commands run after waking");
        await provider.destroy(again, live());
        destroyed = true;
        const fresh = await provider.ensure(bot, live());
        await assert.rejects(provider.files.read(fresh, "kept.txt", live()));
        await provider.destroy(fresh, live());
      } finally {
        if (!destroyed) await provider.destroy(h, live());
      }
    });
  });
}
