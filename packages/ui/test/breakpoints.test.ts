// The layout breakpoints (#174): tokens, code and every stylesheet's @media widths agree.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BP_DESKTOP, BP_PHONE, layoutFor } from "../src/theme/breakpoints.ts";

const src = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const tokens = readFileSync(join(src, "theme", "tokens.css"), "utf8");

function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? cssFiles(join(dir, e.name)) : e.name.endsWith(".css") ? [join(dir, e.name)] : [],
  );
}

test("breakpoints: the tokens and the code say the same widths", () => {
  assert.equal(/--bp-phone:\s*(\d+)px/.exec(tokens)?.[1], String(BP_PHONE));
  assert.equal(/--bp-desktop:\s*(\d+)px/.exec(tokens)?.[1], String(BP_DESKTOP));
});

test("breakpoints: every @media width is one of the breakpoints' edges", () => {
  // The shortcuts sheet's two columns fold at 720px: older than the breakpoints, and only about that dialog.
  const allowed = new Set([BP_PHONE - 1, BP_PHONE, BP_DESKTOP - 1, BP_DESKTOP, 720]);
  const odd: string[] = [];
  for (const file of cssFiles(src)) {
    for (const m of readFileSync(file, "utf8").matchAll(/@media[^{]*?\((?:max|min)-width:\s*(\d+)px\)/g)) {
      if (!allowed.has(Number(m[1]))) odd.push(`${relative(src, file)}: ${m[0]}`);
    }
  }
  assert.deepEqual(odd, []);
});

test("breakpoints: phone below 640, narrow up to 1099, desktop from 1100", () => {
  assert.equal(layoutFor(390), "phone");
  assert.equal(layoutFor(639), "phone");
  assert.equal(layoutFor(640), "narrow");
  assert.equal(layoutFor(1099), "narrow");
  assert.equal(layoutFor(1100), "desktop");
  assert.equal(layoutFor(1040), "narrow");
});
