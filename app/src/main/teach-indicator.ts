// Teach a task (#261): Electron's side of recording, the screen capture and the always-on-top "Recording" pill.
import { BrowserWindow, desktopCapturer, screen } from "electron";
import { clock, INDICATOR_SIZE, indicatorHtml, STOP_URL } from "./teach-pill.ts";
import type { TeachIndicator } from "./teach-recorder.ts";

/** The pill, top right of the main display, above other windows, out of the taskbar. */
export function electronIndicator(): TeachIndicator {
  let win: BrowserWindow | undefined;
  return {
    open(onStop) {
      win?.destroy();
      const area = screen.getPrimaryDisplay().workArea;
      const w = new BrowserWindow({
        width: INDICATOR_SIZE.width,
        height: INDICATOR_SIZE.height,
        x: area.x + area.width - INDICATOR_SIZE.width - 16,
        y: area.y + 16,
        frame: false,
        transparent: true,
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        show: false,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: true },
      });
      w.setAlwaysOnTop(true, "screen-saver");
      w.setVisibleOnAllWorkspaces(true);
      w.webContents.on("will-navigate", (event, url) => {
        event.preventDefault();
        if (url === STOP_URL) onStop();
      });
      w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      w.once("ready-to-show", () => w.showInactive());
      w.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(indicatorHtml())}`).catch((err: unknown) =>
        console.error("teach recording: the indicator didn't load", err),
      );
      win = w;
    },
    tick(seconds) {
      const w = win;
      if (!w || w.isDestroyed()) return;
      w.webContents
        .executeJavaScript(`document.getElementById("t").textContent = ${JSON.stringify(clock(seconds))}`)
        .catch((err: unknown) => console.error("teach recording: the indicator didn't update", err));
    },
    close() {
      if (win && !win.isDestroyed()) win.destroy();
      win = undefined;
    },
  };
}

/** One frame of the main display as JPEG, its long side 1280 px. */
export async function captureScreen(): Promise<Uint8Array> {
  const display = screen.getPrimaryDisplay();
  const { width, height } = display.size;
  const scale = 1280 / Math.max(width, height);
  const sources = await desktopCapturer.getSources({
    types: ["screen"],
    thumbnailSize: { width: Math.round(width * scale), height: Math.round(height * scale) },
  });
  const source = sources.find((s) => s.display_id === String(display.id)) ?? sources[0];
  if (!source || source.thumbnail.isEmpty()) throw new Error("no screen to capture");
  return new Uint8Array(source.thumbnail.toJPEG(70));
}
