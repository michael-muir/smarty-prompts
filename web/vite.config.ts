// The web app's build (issue 175): packages/ui on the web Platform, and /sw.js made from src/sw.ts with the shell's
// file list, so each build's worker differs and browsers pick it up as an update.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const dir = dirname(fileURLToPath(import.meta.url));
const pkg: unknown = JSON.parse(readFileSync(join(dir, "..", "app", "package.json"), "utf8"));
const version = typeof pkg === "object" && pkg !== null && "version" in pkg ? String(pkg.version) : "";

function serviceWorker(): Plugin {
  return {
    name: "smartyprompts-service-worker",
    apply: "build",
    generateBundle(_options, bundle) {
      const publicFiles = readdirSync(join(dir, "public")).map((f) => `/${f}`);
      const built = Object.keys(bundle).map((f) => `/${f}`);
      const shell = ["/", ...built, ...publicFiles].filter((p) => p !== "/sw.js" && !p.endsWith(".map")).sort();
      const id = createHash("sha256").update(JSON.stringify(shell)).update(version).digest("hex").slice(0, 16);
      const source = stripTypeScriptTypes(readFileSync(join(dir, "src", "sw.ts"), "utf8"))
        .replace(/^export /gm, "")
        .replace('"__SHELL__"', JSON.stringify(JSON.stringify(shell)))
        .replace('"__VERSION__"', JSON.stringify(id));
      this.emitFile({ type: "asset", fileName: "sw.js", source });
    },
  };
}

export default defineConfig({
  root: dir,
  plugins: [react(), serviceWorker()],
  define: { "import.meta.env.VITE_APP_VERSION": JSON.stringify(version) },
  build: {
    outDir: resolve(dir, "dist"),
    emptyOutDir: true,
    // No inline scripts or styles injected as data: the gateway's CSP allows only same-origin files.
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
  },
  server: { fs: { allow: [resolve(dir, "..")] } },
});
