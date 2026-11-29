// What ships is ours (issue 32): the reference app's name appears in shipped code only in marked migration lines,
// no shipped file is a copy of a reference or design file, and the build doesn't reach into those folders.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";

const ROOT = join(process.cwd(), "..");
const SHIPPED = ["app/src", "server/src", "container"].map((d) => join(ROOT, d));
const BUILT = join(ROOT, "app", "out");
const REFERENCE = ["reference", "design"].map((d) => join(ROOT, d));
const NAME = /grok[ _-]?bot/i;
const MARK = "legacy-name:";

function files(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === "node_modules" || e.name === ".git") return [];
    const p = join(dir, e.name);
    return e.isDirectory() ? files(p) : e.isFile() ? [p] : [];
  });
}

const hash = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");

test("brand: the reference app's name is in shipped code only on marked migration lines", () => {
  const found: string[] = [];
  for (const file of SHIPPED.flatMap(files)) {
    const lines = readFileSync(file, "utf8").split("\n");
    lines.forEach((line, i) => {
      if (NAME.test(line) && !line.includes(MARK) && !(lines[i - 1] ?? "").includes(MARK)) {
        found.push(`${relative(ROOT, file)}:${i + 1}: ${line.trim()}`);
      }
    });
  }
  assert.deepEqual(found, [], "mark a line that must keep the old name with a `legacy-name:` comment saying why");
});

test("brand: no shipped or built file is a copy of a reference or design file", () => {
  const reference = new Map(REFERENCE.flatMap(files).map((p) => [hash(p), relative(ROOT, p)]));
  assert.ok(reference.size > 0, "the reference files are there to compare with");
  const copies = [...SHIPPED, BUILT]
    .flatMap(files)
    .filter((p) => statSync(p).size > 0)
    .flatMap((p) => {
      const same = reference.get(hash(p));
      return same ? [`${relative(ROOT, p)} is ${same}`] : [];
    });
  assert.deepEqual(copies, []);
});

test("brand: the app's build doesn't take files from the reference or design folders", () => {
  for (const name of ["electron.vite.config.ts", "package.json"]) {
    const text = readFileSync(join(ROOT, "app", name), "utf8");
    assert.doesNotMatch(text, /["'/\\](reference|design)[/\\"']/, `${name} names reference/ or design/`);
  }
});
