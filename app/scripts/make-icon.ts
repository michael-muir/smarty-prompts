// Draws the app icon (#46) from the mascot itself: SmartyPrompt's face (the white circle) on the app's dark ground,
// from the same face data as the app's avatars. Writes build-resources/icon.svg; render-icon.mjs makes the PNG.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { EYE, eyeRects, FACES, STROKE, VIEW } from "../src/renderer/src/shell/avatar-faces.ts";

/** The app's own colors (theme tokens): the dark ground, the white bot, and the eyes on a bot. */
const GROUND = "#121212";
const BOT = "#ffffff";
const EYES = "#121212";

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
const svg = [
  `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}" role="img">`,
  "<title>SmartyPrompts</title>",
  `<rect width="${SIZE}" height="${SIZE}" rx="${SIZE * 0.22}" fill="${GROUND}"/>`,
  `<g transform="translate(${offset} ${offset}) scale(${scale})">`,
  `<g transform="rotate(${face.tilt} ${face.pivot[0]} ${face.pivot[1]})">`,
  `<g fill="${BOT}" stroke="${BOT}" stroke-width="${STROKE}" stroke-linejoin="round">${parts}</g>`,
  eyes,
  "</g></g></svg>",
].join("");

const out = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "build-resources", "icon.svg");
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `${svg}\n`);
console.log(`Wrote ${out}`);
