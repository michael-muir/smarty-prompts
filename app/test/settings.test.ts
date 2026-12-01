// App settings: parsing a stored file, checking changes from the renderer, and the store on disk.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkSettingsPatch, DEFAULT_SETTINGS, parseSettings } from "../../packages/contracts/src/settings.ts";
import { adoptOldSettings, SettingsStore } from "../src/main/settings.ts";

test("settings: a missing or bad file gives the defaults, field by field", () => {
  assert.deepEqual(parseSettings(undefined), DEFAULT_SETTINGS);
  assert.deepEqual(parseSettings("nonsense"), DEFAULT_SETTINGS);
  assert.deepEqual(parseSettings({ theme: "dark", spellcheck: "yes", extra: 1, onboarded: false }), {
    ...DEFAULT_SETTINGS,
    theme: "dark",
  });
  assert.deepEqual(parseSettings({ theme: "purple" }).theme, "system");
});

test("settings: a new install isn't onboarded; a file saved before onboarding existed is", () => {
  assert.equal(DEFAULT_SETTINGS.onboarded, false);
  assert.equal(parseSettings(undefined).onboarded, false, "no file: a new install");
  assert.equal(parseSettings({ theme: "dark" }).onboarded, true, "an older file without the field");
  assert.equal(parseSettings({ onboarded: false }).onboarded, false);
  assert.equal(parseSettings({ onboarded: true }).onboarded, true);
  assert.equal(parseSettings({ onboarded: "yes" }).onboarded, false, "a bad value falls back to the default");
  assert.deepEqual(checkSettingsPatch({ onboarded: true }), { onboarded: true });
  assert.equal(checkSettingsPatch({ onboarded: 1 }), undefined);
});

test("settings: a change from the renderer must have known keys and valid values", () => {
  assert.deepEqual(checkSettingsPatch({ theme: "light" }), { theme: "light" });
  assert.deepEqual(checkSettingsPatch({ sendWithCtrlEnter: true, spellcheck: false }), {
    sendWithCtrlEnter: true,
    spellcheck: false,
  });
  assert.equal(checkSettingsPatch({ theme: "purple" }), undefined);
  assert.equal(checkSettingsPatch({ spellcheck: 1 }), undefined);
  assert.equal(checkSettingsPatch({ apiKey: "x" }), undefined, "unknown keys are refused");
  // As it arrives from IPC or JSON: an own "__proto__" key, refused like any unknown key.
  assert.equal(checkSettingsPatch(JSON.parse('{"__proto__":{"theme":"dark"}}')), undefined);
  assert.equal(checkSettingsPatch(null), undefined);
});

test("settings store: defaults when there's no file, saves changes, reloads them, survives a bad file", () => {
  const dir = mkdtempSync(join(tmpdir(), "smarty-settings-"));
  try {
    const file = join(dir, "nested", "settings.json");
    const store = new SettingsStore(file);
    assert.deepEqual(store.get(), DEFAULT_SETTINGS);
    assert.deepEqual(store.set({ theme: "light" }).theme, "light");
    assert.equal(new SettingsStore(file).get().theme, "light", "a new store reads what was saved");
    assert.equal(JSON.parse(readFileSync(file, "utf8")).theme, "light");

    writeFileSync(file, "{ not json");
    assert.deepEqual(
      new SettingsStore(file).get(),
      { ...DEFAULT_SETTINGS, onboarded: true },
      "defaults, but a damaged file means someone has used the app",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("settings store: a save that fails leaves the settings as they were", () => {
  const dir = mkdtempSync(join(tmpdir(), "smarty-settings-"));
  try {
    // A folder where the file should be: every write fails.
    const file = join(dir, "settings.json");
    const store = new SettingsStore(file);
    mkdirSync(`${file}.tmp`);
    assert.throws(() => store.set({ sendWithCtrlEnter: true }));
    assert.equal(store.get().sendWithCtrlEnter, false, "not changed in memory either");
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("settings: a file saved under the app's old name is brought over once, never over a newer one", () => {
  const dir = mkdtempSync(join(tmpdir(), "smarty-settings-"));
  try {
    const oldFile = join(dir, "grokbot-clone-app", "settings.json");
    const newFile = join(dir, "SmartyPrompts", "settings.json");
    mkdirSync(join(dir, "grokbot-clone-app"));
    writeFileSync(oldFile, JSON.stringify({ theme: "light" }));
    adoptOldSettings(oldFile, newFile);
    assert.equal(new SettingsStore(newFile).get().theme, "light");

    writeFileSync(oldFile, JSON.stringify({ theme: "dark" }));
    adoptOldSettings(oldFile, newFile);
    assert.equal(new SettingsStore(newFile).get().theme, "light", "an existing file is never replaced");
    adoptOldSettings(join(dir, "missing.json"), join(dir, "elsewhere", "settings.json"));
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("settings: automatic updates (issue 134) are on by default, and turning them off is kept", () => {
  assert.equal(DEFAULT_SETTINGS.autoUpdate, true);
  assert.equal(parseSettings({ onboarded: true }).autoUpdate, true, "an older file without the field");
  assert.equal(parseSettings({ autoUpdate: false }).autoUpdate, false);
  assert.equal(parseSettings({ autoUpdate: "no" }).autoUpdate, true);
  assert.deepEqual(checkSettingsPatch({ autoUpdate: false }), { autoUpdate: false });
  assert.equal(checkSettingsPatch({ autoUpdate: 0 }), undefined);
});
