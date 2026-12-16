// Keeps an installed app up to date (#46) from GitHub Releases, or says a new one is out where it can't (macOS), and
// tells the app's windows how it's going (#134).
import { app, BrowserWindow, Notification, shell } from "electron";
import electronUpdater from "electron-updater";
import type { UpdateStatus } from "../../../packages/contracts/src/updates.ts";
import { UpdateController } from "./update-controller.ts";
import { CHECK_EVERY_MS, installArgs, isNewer, offReason, updatePlan } from "./update-plan.ts";
import { UPDATING_SIZE, updatingHtml } from "./updating-page.ts";

const RELEASES = "https://api.github.com/repos/michael-muir/smarty-prompts/releases/latest";

export interface UpdateHooks {
  /** Every change of status, for the windows. */
  onStatus(status: UpdateStatus): void;
  /** The user clicked the "update ready" notice: show Settings › Updates. */
  showUpdates(): void;
  /** Stops the gateway before the installer starts, so it doesn't find the app's processes still running. */
  beforeInstall(): Promise<void>;
}

/** Notices held here, or one could be collected before the user clicks it, and the click would do nothing. */
const shown = new Set<Notification>();

function notify(title: string, body: string, onClick: () => void): void {
  if (!Notification.isSupported()) {
    console.warn(`${title}: ${body} (this system can't show a notification)`);
    return;
  }
  const note = new Notification({ title, body });
  note.on("click", onClick);
  note.on("close", () => shown.delete(note));
  shown.add(note);
  note.show();
}

export function createUpdates(hooks: UpdateHooks): UpdateController {
  const plan = updatePlan(app.isPackaged, process.platform, process.env);
  const deps = {
    onStatus: hooks.onStatus,
    every: (ms: number, fn: () => void) => {
      const timer = setInterval(fn, ms);
      timer.unref();
      return () => clearInterval(timer);
    },
    now: () => Date.now(),
    warn: (message: string, err: unknown) => console.warn(message, err),
  };
  if (plan === "none") {
    return new UpdateController(
      // Never called: the controller does nothing while its status is "off".
      { ...deps, check: async () => {}, install: () => {}, onReady: () => {} },
      { state: "off", why: offReason(app.isPackaged, process.env) },
      CHECK_EVERY_MS,
    );
  }

  if (plan === "notify") {
    let notified: string | undefined;
    const controller: UpdateController = new UpdateController(
      {
        ...deps,
        check: async () => {
          const found = await latestRelease();
          if (!found || !isNewer(found.tag, app.getVersion())) {
            controller.event({ kind: "none" });
            return;
          }
          const version = found.tag.replace(/^v/i, "");
          controller.event({ kind: "out", version, url: found.url });
          if (notified === found.tag) return;
          notified = found.tag;
          notify("A new SmartyPrompts is out", `Version ${version} is ready to download.`, hooks.showUpdates);
        },
        install: (status) => {
          if (status.state === "available") void shell.openExternal(status.url);
        },
        onReady: () => {},
      },
      { state: "idle" },
      CHECK_EVERY_MS,
    );
    return controller;
  }

  const updater = electronUpdater.autoUpdater;
  const controller = new UpdateController(
    {
      ...deps,
      // Its result is reported through the events below; only a failure to start comes back here.
      check: () => updater.checkForUpdates().then(() => undefined),
      // quitAndInstall starts the installer at once and quits only after, so the gateway is stopped first. The
      // "Updating…" window covers that wait and stays until the app quits (#403); Windows then shows the
      // installer's own progress. Reopens the app once installed.
      install: () => {
        showUpdatingWindow();
        void hooks.beforeInstall().finally(() => {
          const { silent, runAfter } = installArgs(process.platform);
          updater.quitAndInstall(silent, runAfter);
          // If the installer couldn't start, the app would carry on without its gateway: quit instead.
          setTimeout(() => app.quit(), 5_000).unref();
        });
      },
      onReady: (version) =>
        notify(
          "SmartyPrompts update ready",
          `Version ${version} installs the next time you quit SmartyPrompts, or restart it now from Settings.`,
          hooks.showUpdates,
        ),
    },
    { state: "idle" },
    CHECK_EVERY_MS,
  );
  updater.on("checking-for-update", () => controller.event({ kind: "checking" }));
  updater.on("update-available", (info) => controller.event({ kind: "found", version: info.version }));
  updater.on("download-progress", (p) => controller.event({ kind: "progress", percent: p.percent }));
  updater.on("update-downloaded", (info) => controller.event({ kind: "downloaded", version: info.version }));
  updater.on("update-not-available", () => controller.event({ kind: "none" }));
  updater.on("error", (err) => controller.event({ kind: "error", error: err }));
  return controller;
}

/**
 * A small frameless "Updating SmartyPrompts…" window in place of the app's windows, which hide: from here until the
 * new version opens, the app would otherwise look like it had vanished. It closes with the app.
 */
function showUpdatingWindow(): void {
  const others = BrowserWindow.getAllWindows();
  const win = new BrowserWindow({
    width: UPDATING_SIZE.width,
    height: UPDATING_SIZE.height,
    center: true,
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    title: "Updating SmartyPrompts",
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false },
  });
  win.webContents.on("will-navigate", (event) => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.once("ready-to-show", () => {
    win.show();
    for (const other of others) if (!other.isDestroyed()) other.hide();
  });
  win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(updatingHtml())}`).catch((err: unknown) => {
    console.error("update: the Updating window didn't load", err);
  });
}

async function latestRelease(): Promise<{ tag: string; url: string } | undefined> {
  const res = await fetch(RELEASES, {
    headers: { accept: "application/vnd.github+json", "user-agent": "SmartyPrompts" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  const release = (await res.json()) as { tag_name?: unknown; html_url?: unknown };
  const tag = typeof release.tag_name === "string" ? release.tag_name : "";
  const url = typeof release.html_url === "string" ? release.html_url : "";
  return tag && url.startsWith("https://github.com/") ? { tag, url } : undefined;
}
