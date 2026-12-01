// The shared packages reach the app shell only through Platform: no window.desktop, no imports from app/.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const packages = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const app = resolve(packages, "..", "app");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" ? [] : sources(p);
    return /\.tsx?$/.test(e.name) ? [p] : [];
  });
}

const shared = ["contracts", "client", "ui"].flatMap((name) => sources(join(packages, name, "src")));

test("platform: the shared packages have sources to check", () => {
  assert.ok(shared.some((f) => f.endsWith("App.tsx")));
});

test("platform: no shared source uses window.desktop", () => {
  const found = shared.filter((f) => readFileSync(f, "utf8").includes("window.desktop"));
  assert.deepEqual(
    found.map((f) => relative(packages, f)),
    [],
  );
});

test("platform: no shared source imports from the desktop app", () => {
  const found: string[] = [];
  for (const file of shared) {
    for (const [, spec] of readFileSync(file, "utf8").matchAll(/from\s+"(\.[^"]+)"/g)) {
      const target = resolve(dirname(file), spec);
      if (!relative(app, target).startsWith("..")) found.push(`${relative(packages, file)}: ${spec}`);
    }
  }
  assert.deepEqual(found, []);
});
