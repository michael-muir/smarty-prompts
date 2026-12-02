// The gateway the browser tests run against (issue 175): a fresh data folder with one fake bot, the built web app at /,
// loopback only. Started by Playwright's webServer; it stops when Playwright does.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = mkdtempSync(join(tmpdir(), "smarty-e2e-"));
writeFileSync(
  join(dataDir, "bots.json"),
  JSON.stringify([{ id: "nova", name: "Nova", provider: "fake", avatar: { shape: "circle", color: "amber" } }]),
);
Object.assign(process.env, {
  DATA_DIR: dataDir,
  PORT: process.env.E2E_PORT ?? "8788",
  WEB_DIR: resolve(here, "..", "dist"),
  BOT_COMPUTER: "folder",
  SECRET_STORE: "file",
  GATEWAY_URL: "",
});
console.log(`e2e gateway data: ${dataDir}`);
await import("../../server/src/main.ts");
