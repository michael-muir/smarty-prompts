// electron-builder's afterPack hook (#46): copies the gateway's production node_modules into the packed app, which
// extraResources leaves out whatever its filter says. Runs before the installers are made from the packed app.
import { cpSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";

/** @param {{ appOutDir: string; electronPlatformName: string; packager: { appInfo: { productFilename: string } } }} context */
export default async function afterPack(context) {
  const resources =
    context.electronPlatformName === "darwin"
      ? join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, "Contents", "Resources")
      : join(context.appOutDir, "resources");
  const from = resolve(import.meta.dirname, "..", "stage", "server", "node_modules");
  if (!existsSync(from)) throw new Error(`Nothing staged at ${from}: run npm run stage first.`);
  cpSync(from, join(resources, "server", "node_modules"), { recursive: true, verbatimSymlinks: true });
  console.log(`  • copied the gateway's node_modules into ${resources}`);
}
