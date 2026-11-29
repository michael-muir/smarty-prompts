// Installed builds (#46): where the gateway runs from, and how each system gets updates.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { runtimeFor } from "../src/main/runtime-paths.ts";
import { isNewer, updatePlan } from "../src/main/update-plan.ts";

const base = {
  appPath: join("/repo", "app"),
  resourcesPath: join("/Apps", "SmartyPrompts", "resources"),
  execPath: join("/Apps", "SmartyPrompts", "SmartyPrompts.exe"),
  userData: join("/Users", "me", "AppData", "SmartyPrompts"),
};

test("runtime: development uses the repo and node on the PATH, with the environment as it is", () => {
  const env = { DATA_DIR: "/tmp/data" };
  assert.deepEqual(runtimeFor({ ...base, packaged: false, env }), {
    serverDir: join("/repo", "server"),
    node: "node",
    env,
  });
});

test("runtime: an installed app runs the gateway from its resources on its own Node, data in the user's folder", () => {
  const r = runtimeFor({ ...base, packaged: true, env: { PATH: "/bin" } });
  assert.equal(r.serverDir, join(base.resourcesPath, "server"));
  assert.equal(r.node, base.execPath);
  assert.equal(r.env.ELECTRON_RUN_AS_NODE, "1");
  assert.equal(r.env.DATA_DIR, join(base.userData, "gateway-data"));
  assert.equal(r.env.PATH, "/bin");
  assert.equal(runtimeFor({ ...base, packaged: true, env: { DATA_DIR: "/mine" } }).env.DATA_DIR, "/mine");
});

test("updates: auto on Windows and AppImage, a notice on macOS until signing, none for deb, rpm or development", () => {
  assert.equal(updatePlan(true, "win32", {}), "auto");
  assert.equal(updatePlan(true, "darwin", {}), "notify");
  assert.equal(updatePlan(true, "linux", { APPIMAGE: "/home/me/SmartyPrompts.AppImage" }), "auto");
  assert.equal(updatePlan(true, "linux", {}), "none");
  assert.equal(updatePlan(false, "win32", {}), "none");
  assert.equal(updatePlan(true, "win32", { SMARTY_NO_UPDATES: "1" }), "none");
});

test("updates: a release is newer by version, and a release beats its own pre-releases", () => {
  assert.equal(isNewer("v1.2.0", "1.1.9"), true);
  assert.equal(isNewer("v1.10.0", "1.9.0"), true);
  assert.equal(isNewer("v1.0.0", "1.0.0"), false);
  assert.equal(isNewer("v0.9.0", "1.0.0"), false);
  assert.equal(isNewer("v1.0.0", "1.0.0-rc.2"), true);
  assert.equal(isNewer("v1.0.0-rc.2", "1.0.0"), false);
  assert.equal(isNewer("v0.1.0-rc.10", "0.1.0-rc.9"), true);
});
