// The phone app's build (issue 176): packages/ui on the mobile Platform, into dist for Capacitor. No service worker:
// the app's files are already on the phone.
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const dir = dirname(fileURLToPath(import.meta.url));
const pkg: unknown = JSON.parse(readFileSync(join(dir, "..", "app", "package.json"), "utf8"));
const version = typeof pkg === "object" && pkg !== null && "version" in pkg ? String(pkg.version) : "";

export default defineConfig({
  root: dir,
  plugins: [react()],
  define: { "import.meta.env.VITE_APP_VERSION": JSON.stringify(version) },
  build: { outDir: resolve(dir, "dist"), emptyOutDir: true, assetsInlineLimit: 0 },
  server: { fs: { allow: [resolve(dir, "..")] } },
});
