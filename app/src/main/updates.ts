// Keeps an installed app up to date (#46) from GitHub Releases, or says a new one is out where it can't (macOS).
import { app, Notification, shell } from "electron";
import electronUpdater from "electron-updater";
import { CHECK_EVERY_MS, isNewer, updatePlan } from "./update-plan.ts";

const RELEASES = "https://api.github.com/repos/michael-muir/smarty-prompts/releases/latest";

export function startUpdates(): void {
  const plan = updatePlan(app.isPackaged, process.platform, process.env);
  if (plan === "none") return;
  const check = plan === "auto" ? autoUpdate : notifyIfNewer;
  void check();
  setInterval(() => void check(), CHECK_EVERY_MS).unref();
}

async function autoUpdate(): Promise<void> {
  try {
    // Downloads in the background, installs when the app quits, and tells the user it's ready.
    await electronUpdater.autoUpdater.checkForUpdatesAndNotify({
      title: "SmartyPrompts update ready",
      body: "Version {version} installs the next time you quit SmartyPrompts.",
    });
  } catch (err) {
    console.warn("Couldn't check for updates; trying again later.", err);
  }
}

let notified: string | undefined;
let shown: Notification | undefined;

async function notifyIfNewer(): Promise<void> {
  try {
    const res = await fetch(RELEASES, {
      headers: { accept: "application/vnd.github+json", "user-agent": "SmartyPrompts" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    const release = (await res.json()) as { tag_name?: unknown; html_url?: unknown };
    const tag = typeof release.tag_name === "string" ? release.tag_name : "";
    const url = typeof release.html_url === "string" ? release.html_url : "";
    if (!tag || !url.startsWith("https://github.com/") || !isNewer(tag, app.getVersion()) || notified === tag) return;
    if (!Notification.isSupported()) {
      console.warn(`SmartyPrompts ${tag} is out (${url}), but this system can't show a notification.`);
      return;
    }
    const note = new Notification({
      title: "A new SmartyPrompts is out",
      body: `Version ${tag.replace(/^v/, "")} is ready to download.`,
    });
    note.on("click", () => void shell.openExternal(url));
    note.on("close", () => {
      if (shown === note) shown = undefined;
    });
    // Held here, or it could be collected before the user clicks it, and the click would do nothing.
    shown = note;
    note.show();
    notified = tag;
  } catch (err) {
    console.warn("Couldn't check for a new release; trying again later.", err);
  }
}
