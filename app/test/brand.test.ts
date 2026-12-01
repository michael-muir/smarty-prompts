// Checks that what ships is ours (issue 32): no reference app name, art, or reach into the reference folders.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

/** The repo, from this file's own place: the check must not depend on where it's run from. */
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SHIPPED = [
  "app/src",
  "server/src",
  "packages/contracts/src",
  "packages/client/src",
  "packages/ui/src",
  "container",
].map((d) => join(ROOT, d));
const BUILT = join(ROOT, "app", "out");
/** The reference app's names: its product name, and "Grok" on its own (as in its copy). */
const NAMES = /grok[ _-]?bot|\bgrok\b/i;
/** "xAI Grok" is xAI's public API, named as the ground rules allow; it's no part of the reference app. */
const ALLOWED = /xAI Grok/g;
/** A comment, alone on its line, saying why the next line keeps an old name. */
const MARK = /^\s*\/\/\s*legacy-name:\s*\S/;

function files(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === "node_modules" || e.name === ".git") return [];
    const p = join(dir, e.name);
    return e.isDirectory() ? files(p) : e.isFile() ? [p] : [];
  });
}

const hash = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");

test("brand: the shipped folders are there to check", () => {
  for (const dir of SHIPPED) assert.ok(existsSync(dir), `${relative(ROOT, dir)} is missing`);
});

test("brand: the reference app's name is in shipped code only on a marked migration line", () => {
  const found: string[] = [];
  for (const file of SHIPPED.flatMap(files)) {
    const lines = readFileSync(file, "utf8").split("\n");
    lines.forEach((line, i) => {
      if (NAMES.test(line.replace(ALLOWED, "")) && !MARK.test(lines[i - 1] ?? "")) {
        found.push(`${relative(ROOT, file)}:${i + 1}: ${line.trim()}`);
      }
    });
  }
  assert.deepEqual(found, [], "a line that must keep an old name needs a `// legacy-name: why` comment just above it");
});

test("brand: no shipped or built file is a copy of a reference or design file", () => {
  // The tracked files only: local tool output under design/ (browser profiles, captures) isn't reference material.
  const tracked = execFileSync("git", ["ls-files", "-z", "reference", "design"], { cwd: ROOT, encoding: "utf8" })
    .split("\0")
    .filter(Boolean)
    .map((p) => join(ROOT, p));
  const reference = new Map(tracked.map((p) => [hash(p), relative(ROOT, p)]));
  assert.ok(reference.size > 0, "the reference files are there to compare with");
  // In the release workflow, also the packaged app's own files (#46).
  const packaged = process.env.BRAND_PACKAGED ? [process.env.BRAND_PACKAGED] : [];
  const copies = [...SHIPPED, BUILT, ...packaged]
    .flatMap(files)
    .filter((p) => statSync(p).size > 0)
    .flatMap((p) => {
      const same = reference.get(hash(p));
      return same ? [`${relative(ROOT, p)} is ${same}`] : [];
    });
  assert.deepEqual(copies, []);
});

test("brand: no shipped code or build config points into the reference or design folders", () => {
  // A path into them, in an import or anywhere else: Vite would bundle (or inline) what it names, so a byte check
  // of the build can't be relied on to catch it.
  const into = /["'`]\.{0,2}\/(?:[^"'`]*\/)?(reference|design)\//;
  const sources = [
    ...SHIPPED.flatMap(files),
    ...["electron.vite.config.ts", "package.json"].map((n) => join(ROOT, "app", n)),
  ];
  const found = sources.flatMap((file) =>
    readFileSync(file, "utf8")
      .split("\n")
      .flatMap((line, i) => (into.test(line) ? [`${relative(ROOT, file)}:${i + 1}: ${line.trim()}`] : [])),
  );
  assert.deepEqual(found, []);
});
