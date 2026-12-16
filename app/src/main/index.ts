// Desktop app entry point: starts or attaches to the gateway, opens the window, wires IPC, and runs the
// `--smoke` check used by CI.
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  app,
  BrowserWindow,
  Menu,
  type MenuItemConstructorOptions,
  nativeTheme,
  safeStorage,
  session,
  shell,
} from "electron";
import type { GatewayClient } from "../../../packages/client/src/gateway-client.ts";
import type { WhereChoice } from "../../../packages/contracts/src/platform.ts";
import { GrantStore } from "../../../server/src/local/grants.ts";
import { startupTimer } from "../../../server/src/startup-timer.ts";
import { CHANNELS, type ConnectionInfo } from "../shared/ipc.ts";
import { type GatewayHandle, startGateway } from "./gateway-process.ts";
import { registerIpc } from "./ipc-main.ts";
import { type HelperSupervisor, superviseHelper } from "./local-helper.ts";
import { allowPermission } from "./media-permission.ts";
import { ownPageCheck } from "./own-page.ts";
import { frameOptions, platformFor } from "./platform/index.ts";
import { runtimeFor } from "./runtime-paths.ts";
import { checkServerUrl, DeviceTokenStore, joinTeam, parsePairLink, redeemCode, signIn } from "./server-connect.ts";
import { adoptOldSettings, SettingsStore } from "./settings.ts";
import { bringToFront, takesLock } from "./single-instance.ts";
import { captureScreen, electronIndicator } from "./teach-indicator.ts";
import { removeLeftovers, TeachRecorder } from "./teach-recorder.ts";
import type { UpdateController } from "./update-controller.ts";
import { createUpdates } from "./updates.ts";
import { windowBackground } from "./window-theme.ts";

// One app at a time: a second launch hands over to the running one and exits before it reads settings or starts
// a gateway. process.exit, not app.quit: app.quit returns, and the rest of this module would still run.
if (takesLock(process.argv, process.env.ELECTRON_RENDERER_URL) && !app.requestSingleInstanceLock()) {
  console.log("SmartyPrompts is already running; showing it.");
  process.exit(0);
}

const SMOKE = process.argv.includes("--smoke");
const SMOKE_TIMEOUT_MS = 30_000;
const platform = platformFor();
const rendererUrl = process.env.ELECTRON_RENDERER_URL;
const rendererFile = fileURLToPath(new URL("../renderer/index.html", import.meta.url));
const preloadFile = fileURLToPath(new URL("../preload/index.cjs", import.meta.url));

// The system theme can change under "Follow System": the windows' backgrounds follow it.
nativeTheme.on("updated", () => {
  for (const win of BrowserWindow.getAllWindows())
    win.setBackgroundColor(windowBackground(nativeTheme.shouldUseDarkColors));
});

// Read before the app is ready: hardware acceleration can only be turned off this early.
const settingsFile = join(app.getPath("userData"), "settings.json");
// The app had a working name before; bring its settings along once.
// legacy-name: the old app folder's name, read only to move its settings.
adoptOldSettings(join(app.getPath("appData"), "grokbot-clone-app", "settings.json"), settingsFile);
const settings = new SettingsStore(settingsFile);
if (!settings.get().hardwareAcceleration) app.disableHardwareAcceleration();

/** Applies the settings that take effect at once (the theme flows into prefers-color-scheme). */
function applySettings(): void {
  const s = settings.get();
  nativeTheme.themeSource = s.theme;
  for (const win of BrowserWindow.getAllWindows())
    win.setBackgroundColor(windowBackground(nativeTheme.shouldUseDarkColors));
  // Off means off: with no languages Chromium has no dictionary to fetch (Linux downloads them), not only no
  // underlines (#178). On again gets the languages it started with back.
  const spell = session.defaultSession;
  spellLanguages ??= spell.getSpellCheckerLanguages();
  spell.setSpellCheckerEnabled(s.spellcheck);
  spell.setSpellCheckerLanguages(s.spellcheck ? spellLanguages : []);
}
/** The spell checker's languages before the app changed them. */
let spellLanguages: string[] | undefined;

let handle: GatewayHandle | undefined;
/** This computer's side of the local executor: the helper's audit log and the user's rules (#30, #31). */
const localDataDir = join(app.getPath("userData"), "local");
/** The local executor's helper (#30), started once the gateway is up. */
let helper: HelperSupervisor | undefined;
let connection: ConnectionInfo | undefined;
let stoppingGateway = false;
const startup = new AbortController();

// The repo in development; the app's resources and its own Node when installed (#46).
const runtime = runtimeFor({
  packaged: app.isPackaged,
  appPath: app.getAppPath(),
  resourcesPath: process.resourcesPath,
  execPath: process.execPath,
  userData: app.getPath("userData"),
  env: process.env,
  platform: process.platform,
  home: app.getPath("home"),
});
const { serverDir } = runtime;
/** A server this device signed in to keeps its device token here, encrypted by the OS (issue 161). */
const deviceTokens = new DeviceTokenStore(join(app.getPath("userData"), "device-token.bin"), safeStorage);
/** Where the bots run, as this start found it: a later change applies on the next start. */
const where = settings.get().gateway;
/** Quitting from "Quit and stop bots": a background gateway stops too. */
let stopBots = false;

/** Each startup step's time since the app process began, for diagnosing a slow launch (#403). */
const startupSteps = startupTimer();
let rendererReady = false;

async function launch(): Promise<GatewayHandle> {
  const base = { serverDir, node: runtime.node, env: runtime.env, signal: startup.signal };
  if (where.mode === "server") {
    // safeStorage can only decrypt once the app is ready.
    await app.whenReady();
    const token = deviceTokens.load();
    if (!token) {
      throw new Error(`Sign in to ${where.url} again: Settings, General, Where bots run.`);
    }
    return startGateway({ ...base, server: { url: where.url, token } });
  }
  if (!settings.get().keepRunning) return startGateway(base);
  const dataDir = runtime.env.DATA_DIR || join(serverDir, "..", "data");
  return startGateway({
    ...base,
    background: {
      lockFile: join(dataDir, "gateway.lock"),
      logFile: join(app.getPath("logs"), "gateway.log"),
      version: app.getVersion(),
    },
  });
}

const gateway: Promise<GatewayClient> = launch().then(
  (h) => {
    startupSteps.step("gateway healthy");
    handle = h;
    connection = { ok: true, url: h.client.baseUrl, spawned: h.spawned };
    // A server's bots don't act on this computer until that has its own consent (issue 161).
    if (!stoppingGateway && where.mode === "local") {
      helper = superviseHelper({
        serverDir,
        node: runtime.node,
        env: runtime.env,
        gatewayUrl: h.client.baseUrl,
        ...(h.token ? { token: h.token } : {}),
        dataDir: localDataDir,
      });
    }
    void h.exited.then(() => {
      if (stoppingGateway) return;
      connection = { ok: false, error: "The gateway stopped. Restart the app to reconnect." };
      console.error(connection.error);
    });
    return h.client;
  },
  (err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    connection = { ok: false, error: message };
    if (!stoppingGateway) console.error(`Couldn't connect to the gateway: ${message}`);
    throw err;
  },
);
// Callers see the failure through `connection`; this only stops an unhandled-rejection crash.
gateway.catch(() => {});

/** Stops a gateway this app started. One still starting up is abandoned at once (and stopped by the launcher). */
async function stopGateway(): Promise<void> {
  stoppingGateway = true;
  startup.abort();
  await gateway.catch(() => {});
  // The helper first: it says bye to the gateway while it's still there.
  await helper?.stop();
  // A background gateway keeps the bots (and their routines) running unless asked to stop with them.
  if (handle?.detached && settings.get().keepRunning && !stopBots) return;
  if (handle?.spawned || handle?.detached) await handle.stop();
}

/** Signs in to a server or goes back to this computer, then restarts the app with the choice. */
async function chooseWhere(choice: WhereChoice): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    if (choice.kind === "local") {
      deviceTokens.clear();
      settings.set({ gateway: { mode: "local" }, onboarded: true });
    } else {
      if (!deviceTokens.canKeep()) {
        return { ok: false, error: "This computer has no safe place for the sign-in, so it can't use a server yet." };
      }
      const link = choice.kind === "code" ? parsePairLink(choice.code) : undefined;
      const checked = checkServerUrl(link?.url ?? choice.url);
      if (!checked.ok) return { ok: false, error: checked.reason };
      const label = hostname() || "Desktop";
      const signal = AbortSignal.timeout(20_000);
      const issued =
        choice.kind === "sign-in"
          ? await signIn(checked.url, choice.name, choice.password, label, fetch, signal)
          : choice.kind === "join"
            ? await joinTeam(checked.url, choice.token, choice.name, choice.password, label, fetch, signal)
            : await redeemCode(checked.url, link?.code ?? choice.code, label, fetch, signal);
      deviceTokens.save(issued.token);
      settings.set({ gateway: { mode: "server", url: checked.url, deviceId: issued.deviceId }, onboarded: true });
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  // A local gateway this app runs stops; the new choice takes over on the restart.
  stopBots = true;
  setTimeout(() => {
    app.relaunch();
    app.quit();
  }, 200);
  return { ok: true };
}

const isOwnPage = ownPageCheck(rendererUrl, rendererFile);

/** The microphone for voice chat (#36): only the app's own page, audio only. Other permissions keep Electron's default. */
function guardPermissions(): void {
  const s = session.defaultSession;
  s.setPermissionRequestHandler((_wc, permission, callback, details) => {
    const media = "mediaTypes" in details ? details.mediaTypes : undefined;
    if (permission !== "media") return callback(true);
    callback(
      allowPermission(
        permission,
        { requestingUrl: details.requestingUrl, ...(media ? { mediaTypes: media } : {}) },
        isOwnPage,
      ),
    );
  });
  s.setPermissionCheckHandler((_wc, permission, origin, details) =>
    permission === "media" ? isOwnPage(details.requestingUrl ?? origin) && details.mediaType !== "video" : true,
  );
}

/** Windows that have painted: before that, showing one would flash an empty frame. */
const readyWindows = new WeakSet<BrowserWindow>();
let quitting = false;

function createWindow(): BrowserWindow {
  guardPermissions();
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    show: false,
    title: "SmartyPrompts",
    // The theme's own background before the page paints, so opening (or resizing) never flashes the other theme.
    backgroundColor: windowBackground(nativeTheme.shouldUseDarkColors),
    // macOS: the buttons over the sidebar rail; the page leaves room for them (#117).
    ...frameOptions(platform),
    webPreferences: { preload: preloadFile, sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  // Out of sight, not removed: the menu carries the Settings shortcut and the edit and view roles. Hidden where its
  // shortcuts still fire (Windows: auto-hide would bring the bar back on Alt, a key our shortcuts use); auto-hidden
  // on Linux, where a hidden bar's shortcuts may not.
  if (platform.menuBar === "hidden") win.setMenuBarVisibility(false);
  if (platform.menuBar === "auto-hide") win.setAutoHideMenuBar(true);
  // macOS hides the window's buttons in full screen, so the page drops the room it keeps for them (#117).
  // A recording outlives no window: nothing would be left to stop it or delete it (#261).
  win.on("closed", () => {
    teachRecorder.discard().catch((err: unknown) => console.error("Couldn't delete the teach recording", err));
  });
  win.on("enter-full-screen", () => win.webContents.send(CHANNELS.fullScreen, true));
  win.on("leave-full-screen", () => win.webContents.send(CHANNELS.fullScreen, false));
  win.once("ready-to-show", () => {
    readyWindows.add(win);
    if (!SMOKE) win.show();
  });
  // The window only ever shows the app. Links open in the user's browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, url) => {
    if (!isOwnPage(url)) event.preventDefault();
  });
  if (rendererUrl) void win.loadURL(rendererUrl);
  else void win.loadFile(rendererFile);
  return win;
}

function buildMenu(): Menu {
  const openSettings: MenuItemConstructorOptions = {
    label: "Settings…",
    accelerator: "CmdOrCtrl+,",
    click: () => {
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
      win?.webContents.send(CHANNELS.settingsOpen);
    },
  };
  // Roles carry each OS's own shortcuts (CmdOrCtrl+C, Cmd+Q on macOS, and so on).
  const first: MenuItemConstructorOptions =
    process.platform === "darwin"
      ? {
          label: app.name,
          submenu: [
            { role: "about" },
            { type: "separator" },
            openSettings,
            { type: "separator" },
            { role: "services" },
            { type: "separator" },
            { role: "hide" },
            { role: "hideOthers" },
            { role: "unhide" },
            { type: "separator" },
            ...stopItems(),
            { role: "quit" },
          ],
        }
      : { label: "File", submenu: [openSettings, { type: "separator" }, ...stopItems(), { role: "quit" }] };
  const template: MenuItemConstructorOptions[] = [
    first,
    { role: "editMenu" },
    { role: "viewMenu" },
    { role: "windowMenu" },
  ];
  return Menu.buildFromTemplate(template);
}

/** "Quit and stop bots", while bots keep running after the app closes (issue 161). */
function stopItems(): MenuItemConstructorOptions[] {
  if (where.mode !== "local" || !settings.get().keepRunning) return [];
  return [
    {
      label: "Quit and Stop Bots",
      click: () => {
        stopBots = true;
        app.quit();
      },
    },
  ];
}

/** Made once the app is ready: electron-updater reads the app's details when it's first used. */
let updates: UpdateController | undefined;

/** The update notice was clicked: bring a window up on Settings › Updates. */
function showUpdates(): void {
  if (quitting) return;
  let win = BrowserWindow.getAllWindows()[0];
  // A window that's still loading (or a new one) shows itself once it's ready.
  if (!win) win = createWindow();
  else if (readyWindows.has(win)) bringToFront(win);
  const send = () => win.webContents.send(CHANNELS.settingsOpen, "updates");
  if (win.webContents.isLoading()) win.webContents.once("did-finish-load", send);
  else send();
}

let smokeTimer: ReturnType<typeof setTimeout> | undefined;
let smokeDone = false;

/** Ends a smoke run, once. app.exit skips will-quit, so the gateway is stopped here first. */
async function exitSmoke(code: number, line: string) {
  if (smokeDone) return;
  smokeDone = true;
  clearTimeout(smokeTimer);
  (code === 0 ? console.log : console.error)(line);
  await stopGateway();
  app.exit(code);
}

// Teach a task (#261): one recording at a time, its frames in a temp folder until the app discards them. Folders a
// crash left behind go at start.
removeLeftovers(tmpdir());
const teachRecorder = new TeachRecorder({
  capture: captureScreen,
  indicator: electronIndicator(),
  tempDir: tmpdir(),
  onStopped: () => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send(CHANNELS.teachStopped);
  },
});

registerIpc({
  gateway,
  teach: teachRecorder,
  local: {
    grants: new GrantStore(localDataDir),
    approve: (note) => helper?.approve(note) ?? false,
  },
  connection: async () => {
    await gateway.catch(() => {});
    return connection ?? { ok: false, error: "Still starting" };
  },
  version: app.getVersion(),
  updates: {
    status: () => updates?.status ?? { state: "idle" },
    check: async () => updates?.check(),
    install: () => updates?.install() ?? false,
  },
  isOwnPage,
  where: { choose: chooseWhere },
  openExternal: (url) => shell.openExternal(url),
  onReady: (botCount) => {
    if (!rendererReady) {
      rendererReady = true;
      startupSteps.step("first renderer ready");
    }
    if (SMOKE) void exitSmoke(0, `smoke: ok ${botCount} bots`);
  },
  settings: {
    get: () => settings.get(),
    set: (patch) => {
      const next = settings.set(patch);
      applySettings();
      if (patch.autoUpdate !== undefined) updates?.setAuto(patch.autoUpdate);
      if (patch.keepRunning !== undefined) Menu.setApplicationMenu(buildMenu());
      for (const win of BrowserWindow.getAllWindows()) win.webContents.send(CHANNELS.settingsChanged, next);
      return next;
    },
  },
});

app.whenReady().then(
  () => {
    startupSteps.step("whenReady");
    applySettings();
    Menu.setApplicationMenu(buildMenu());
    updates = createUpdates({
      onStatus: (status) => {
        for (const win of BrowserWindow.getAllWindows()) win.webContents.send(CHANNELS.updatesStatus, status);
      },
      showUpdates,
      beforeInstall: stopGateway,
    });
    createWindow();
    startupSteps.step("window created");
    if (SMOKE) {
      const failed = (fallback: string) =>
        void exitSmoke(1, `smoke: failed: ${connection?.ok === false ? connection.error : fallback}`);
      smokeTimer = setTimeout(() => failed("no ready signal in 30 s"), SMOKE_TIMEOUT_MS);
      gateway.catch(() => failed("the gateway didn't start"));
    } else updates.setAuto(settings.get().autoUpdate);
    app.on("activate", () => {
      if (platform.reopenOnActivate && BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  },
  (err: unknown) => {
    console.error("The app couldn't start", err);
    app.exit(1);
  },
);

// Another launch handed over: show this app instead. Before ready, the window that's about to open will do.
app.on("second-instance", () => {
  // Quitting: the lock is already released, so a launch after this point starts its own app.
  if (!app.isReady() || quitting) return;
  const win = BrowserWindow.getAllWindows()[0];
  if (!win) createWindow();
  else if (readyWindows.has(win)) bringToFront(win);
  // Otherwise it's still loading and shows itself (and takes focus) on ready-to-show.
});

app.on("window-all-closed", () => {
  if (platform.quitWhenAllWindowsClosed) app.quit();
});

// Stop the gateway we started before quitting, once.
app.on("will-quit", (event) => {
  // At once: the quit may not wait for anything after this.
  teachRecorder.discardNow();
  if (!quitting) {
    quitting = true;
    // Stopping the gateway can take seconds; a launch meanwhile must start fresh, not hand over to this one.
    app.releaseSingleInstanceLock();
  }
  if (stoppingGateway) return;
  event.preventDefault();
  void stopGateway().finally(() => app.quit());
});
