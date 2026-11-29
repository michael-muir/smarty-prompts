// Renders build-resources/icon.svg to icon.png (1024 px) with Electron, for electron-builder to make each system's
// icon from. Run with: npx electron scripts/render-icon.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow } from "electron";

const dir = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "build-resources");
const svg = readFileSync(join(dir, "icon.svg"), "utf8");

app.whenReady().then(async () => {
  // Offscreen: a hidden window may never paint, and capturing it would wait forever.
  const win = new BrowserWindow({
    width: 1024,
    height: 1024,
    show: false,
    frame: false,
    transparent: true,
    useContentSize: true,
    webPreferences: { offscreen: true },
  });
  win.webContents.setFrameRate(1);
  const painted = new Promise((done) => win.webContents.once("paint", (_e, _dirty, image) => done(image)));
  const html = `<html><body style="margin:0;background:transparent;overflow:hidden">${svg}</body></html>`;
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  const image = await Promise.race([
    painted,
    new Promise((_, fail) => setTimeout(() => fail(new Error("no paint")), 15_000)),
  ]);
  writeFileSync(join(dir, "icon.png"), image.resize({ width: 1024, height: 1024 }).toPNG());
  console.log(`Wrote ${join(dir, "icon.png")}`);
  app.quit();
});
