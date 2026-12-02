// The gateway the phone flows run against (issue 176): one fake bot, reachable from the emulator or simulator
// (GATEWAY_PUBLIC_URL says how it sees this machine), with a launch token so CI can make a pairing code.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dataDir = mkdtempSync(join(tmpdir(), "smarty-maestro-"));
writeFileSync(
  join(dataDir, "bots.json"),
  JSON.stringify([{ id: "nova", name: "Nova", provider: "fake", avatar: { shape: "circle", color: "amber" } }]),
);
Object.assign(process.env, {
  DATA_DIR: dataDir,
  PORT: process.env.PORT ?? "8788",
  GATEWAY_HOST: "0.0.0.0",
  GATEWAY_TOKEN: process.env.GATEWAY_TOKEN ?? "maestro-launch-token",
  BOT_COMPUTER: "folder",
  SECRET_STORE: "file",
  GATEWAY_URL: "",
});
await import("../../server/src/main.ts");
