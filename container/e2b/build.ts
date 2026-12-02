// Builds the E2B desktop template from the shared desktop image (#170). The owner runs it with their own key; nothing
// else does, and the gateway doesn't depend on it:
//
//   npm --prefix container/e2b install
//   E2B_API_KEY=… npm --prefix container/e2b run build [template-name]
//
// Then put the name in server/.env as E2B_TEMPLATE.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { defaultBuildLogger, Template } from "e2b";
import { e2bDockerfile } from "./dockerfile.ts";

const box = join(import.meta.dirname, "..", "box");
const name = process.argv[2] ?? "smartyprompts-desktop";
if (!process.env.E2B_API_KEY) {
  console.error("Set E2B_API_KEY to your E2B API key to build the template.");
  process.exit(1);
}

const dockerfile = e2bDockerfile(readFileSync(join(box, "Dockerfile"), "utf8"), {
  "desktop.sh": readFileSync(join(box, "desktop.sh"), "utf8"),
  "cdp.py": readFileSync(join(box, "cdp.py"), "utf8"),
});
const built = await Template.build(Template().fromDockerfile(dockerfile), name, {
  cpuCount: 2,
  memoryMB: 4096,
  onBuildLogs: defaultBuildLogger(),
});
console.log(`Built E2B template ${built.name} (${built.templateId}). Set E2B_TEMPLATE=${built.name} in server/.env.`);
