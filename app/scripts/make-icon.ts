// Draws the app icon (#46), the default bot (white circle) with its main-bot badge, from the app's face data and tokens.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { EYE, eyeRects, FACES, STROKE, VIEW } from "../../packages/ui/src/shell/avatar-faces.ts";

const here = dirname(fileURLToPath(import.meta.url));

/** A color from the app's theme tokens (the dark theme's, the default), never a copy of one. */
function token(name: string): string {
  const css = readFileSync(join(here, "..", "..", "packages", "ui", "src", "theme", "tokens.css"), "utf8");
  const found = new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{3,8})\\s*;`).exec(css)?.[1];
  if (!found) throw new Error(`No --${name} color in tokens.css`);
  return found;
}

const GROUND = token("color-app");
const BOT = token("color-bot-white");
const EYES = token("color-on-bot");
const BADGE = token("color-star");

const face = FACES.circle;
const parts = face.parts
  .map((p) =>
    p.kind === "circle"
      ? `<circle cx="${p.cx}" cy="${p.cy}" r="${p.r}"/>`
      : p.kind === "rect"
        ? `<rect x="${p.x}" y="${p.y}" width="${p.width}" height="${p.height}" rx="${p.rx}"/>`
        : `<polygon points="${p.points.map((q) => q.join(",")).join(" ")}"/>`,
  )
  .join("");
const eyes = eyeRects(face)
  .map(
    (e) =>
      `<g transform="rotate(${EYE.slant} ${e.x + e.width / 2} ${e.y + e.height / 2})">` +
      `<rect x="${e.x}" y="${e.y}" width="${e.width}" height="${e.height}" rx="${e.width / 2}" fill="${EYES}"/></g>`,
  )
  .join("");

// The face takes the middle 70% of a rounded square, as app icons do on every system.
const SIZE = 1024;
const scale = (SIZE * 0.7) / VIEW;
const offset = (SIZE - VIEW * scale) / 2;
// The sidebar's main-bot badge (shell.css .tile-badge): a 12px dot with a 2px cutout ring, flush with the bottom-right
// corner of the 36px avatar centered in a 54px tile.
const px = (SIZE * 0.7) / 36;
const badge = { r: 6 * px, c: offset + SIZE * 0.7 - 6 * px, ring: 2 * px };
const svg = [
  `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}" role="img">`,
  "<title>SmartyPrompts</title>",
  `<rect width="${SIZE}" height="${SIZE}" rx="${SIZE * 0.22}" fill="${GROUND}"/>`,
  `<g transform="translate(${offset} ${offset}) scale(${scale})">`,
  `<g transform="rotate(${face.tilt} ${face.pivot[0]} ${face.pivot[1]})">`,
  `<g fill="${BOT}" stroke="${BOT}" stroke-width="${STROKE}" stroke-linejoin="round">${parts}</g>`,
  eyes,
  "</g></g>",
  `<circle cx="${badge.c}" cy="${badge.c}" r="${badge.r + badge.ring}" fill="${GROUND}"/>`,
  `<circle cx="${badge.c}" cy="${badge.c}" r="${badge.r}" fill="${BADGE}"/>`,
  "</svg>",
].join("");

// The same icon for the installers and for the README.
const outs = [
  join(resolve(here, ".."), "build-resources", "icon.svg"),
  join(resolve(here, "..", ".."), "assets", "icon.svg"),
];
for (const out of outs) {
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${svg}\n`);
  console.log(`Wrote ${out}`);
}
