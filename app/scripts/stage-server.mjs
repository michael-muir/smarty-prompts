// Stages what the installed app runs beside itself (#46): the gateway's sources with its production dependencies, and
// the bot computer's image files. electron-builder copies app/stage/* into the app's resources.
import { execSync } from "node:child_process";
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const app = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(app, "..");
const stage = join(app, "stage");

rmSync(stage, { recursive: true, force: true });
const server = join(stage, "server");
mkdirSync(server, { recursive: true });
cpSync(join(repo, "server", "src"), join(server, "src"), { recursive: true });
for (const file of ["package.json", "package-lock.json"]) cpSync(join(repo, "server", file), join(server, file));
// This runner's own native packages (the keychain module, Claude Code's binary), and nothing for development.
// A fixed command line: npm is a .cmd script on Windows, which only a shell can run.
execSync("npm ci --omit=dev --no-audit --no-fund", { cwd: server, stdio: "inherit" });
cpSync(join(repo, "container", "box"), join(stage, "container", "box"), { recursive: true });
console.log(`Staged the gateway and the bot computer's files in ${stage}`);
