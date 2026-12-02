// The bridge between the sandboxed renderer and main: exposes `window.desktop` and nothing else.
import { contextBridge, type IpcRendererEvent, ipcRenderer } from "electron";
import type { UpdateStatus } from "../../../packages/contracts/src/updates.ts";
import { type AppSettings, CHANNELS, type DesktopApi, type StreamEvent } from "../shared/ipc.ts";

let nextStream = 0;

/** Opens a stream in main and routes its events here. Returns the function that closes it. */
function openStream(open: StreamTopic, onEvent: (event: StreamEvent) => void): () => void {
  nextStream += 1;
  const id = `s${nextStream}`;
  const listener = (_event: IpcRendererEvent, streamId: unknown, event: StreamEvent) => {
    if (streamId === id) onEvent(event);
  };
  ipcRenderer.on(CHANNELS.streamEvent, listener);
  ipcRenderer.send(CHANNELS.streamOpen, { id, ...open });
  return () => {
    ipcRenderer.removeListener(CHANNELS.streamEvent, listener);
    ipcRenderer.send(CHANNELS.streamClose, id);
  };
}

type StreamTopic = { topic: "transcript"; botId: string; since: number; room?: true } | { topic: "activity" };

const api: DesktopApi = {
  call: (name, ...args) => ipcRenderer.invoke(CHANNELS.call, name, args),
  callWithId: (id, name, ...args) => ipcRenderer.invoke(CHANNELS.call, name, args, id),
  cancelCall: (id) => ipcRenderer.send(CHANNELS.callCancel, id),
  connection: () => ipcRenderer.invoke(CHANNELS.connection),
  version: () => ipcRenderer.invoke(CHANNELS.version),
  subscribe: (botId, since, onEvent) => openStream({ topic: "transcript", botId, since }, onEvent),
  subscribeRoom: (roomId, since, onEvent) =>
    openStream({ topic: "transcript", botId: roomId, since, room: true }, onEvent),
  activity: (onEvent) => openStream({ topic: "activity" }, onEvent),
  ready: (botCount) => ipcRenderer.send(CHANNELS.ready, botCount),
  settings: {
    get: () => ipcRenderer.invoke(CHANNELS.settingsGet),
    set: (patch) => ipcRenderer.invoke(CHANNELS.settingsSet, patch),
    onChange(listener) {
      const relay = (_event: IpcRendererEvent, settings: AppSettings) => listener(settings);
      ipcRenderer.on(CHANNELS.settingsChanged, relay);
      return () => ipcRenderer.removeListener(CHANNELS.settingsChanged, relay);
    },
    onOpen(listener) {
      const relay = (_event: IpcRendererEvent, page: unknown) => listener(page === "updates" ? page : undefined);
      ipcRenderer.on(CHANNELS.settingsOpen, relay);
      return () => ipcRenderer.removeListener(CHANNELS.settingsOpen, relay);
    },
  },
  updates: {
    get: () => ipcRenderer.invoke(CHANNELS.updatesGet),
    check: () => ipcRenderer.invoke(CHANNELS.updatesCheck),
    install: () => ipcRenderer.invoke(CHANNELS.updatesInstall),
    onStatus(listener) {
      const relay = (_event: IpcRendererEvent, status: UpdateStatus) => listener(status);
      ipcRenderer.on(CHANNELS.updatesStatus, relay);
      return () => ipcRenderer.removeListener(CHANNELS.updatesStatus, relay);
    },
  },
  chooseWhere: (choice) => ipcRenderer.invoke(CHANNELS.whereChoose, choice),
  teach: {
    start: () => ipcRenderer.invoke(CHANNELS.teachStart),
    stop: () => ipcRenderer.invoke(CHANNELS.teachStop),
    discard: () => ipcRenderer.invoke(CHANNELS.teachDiscard),
    onStopped(listener) {
      const relay = () => listener();
      ipcRenderer.on(CHANNELS.teachStopped, relay);
      return () => ipcRenderer.removeListener(CHANNELS.teachStopped, relay);
    },
  },
  onFullScreen(listener) {
    const relay = (_event: IpcRendererEvent, fullScreen: unknown) => listener(fullScreen === true);
    ipcRenderer.on(CHANNELS.fullScreen, relay);
    return () => ipcRenderer.removeListener(CHANNELS.fullScreen, relay);
  },
};

contextBridge.exposeInMainWorld("desktop", api);
