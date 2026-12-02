// Main-process side of the IPC contract: checks every message from the renderer, runs gateway calls, and relays
// transcript streams to the window that opened them.
import { type IpcMainEvent, type IpcMainInvokeEvent, ipcMain, type WebContents } from "electron";
import { type GatewayClient, GatewayError } from "../../../packages/client/src/gateway-client.ts";
import type { StreamState } from "../../../packages/client/src/subscribe.ts";
import type { WhereChoice } from "../../../packages/contracts/src/platform.ts";
import { type AppSettings, checkSettingsPatch } from "../../../packages/contracts/src/settings.ts";
import type { UpdateStatus } from "../../../packages/contracts/src/updates.ts";
import type { GrantStore } from "../../../server/src/local/grants.ts";
import type { ApprovalNote } from "../../../server/src/local/helper.ts";
import { suggestRule } from "../../../server/src/local/rules.ts";
import {
  type CallName,
  type CallResult,
  type Calls,
  CHANNELS,
  type ConnectionInfo,
  checkCall,
  checkStreamOpen,
  checkWhereChoice,
  isSignInUrl,
  type StreamEvent,
} from "../shared/ipc.ts";

type Handlers = {
  [K in CallName]: (client: GatewayClient, args: Calls[K]["args"], deps: IpcDeps) => Promise<Calls[K]["result"]>;
};

/** A call with no result sends `undefined` back over IPC. */
const done = (p: Promise<void>): Promise<undefined> => p.then(() => undefined);

const HANDLERS: Handlers = {
  listBots: (c) => c.listBots(),
  createBot: (c, [input]) => c.createBot(input),
  updateBot: (c, [botId, patch]) => c.updateBot(botId, patch),
  deleteBot: (c, [botId]) => done(c.deleteBot(botId)),
  transcript: (c, [botId, since]) => c.transcript(botId, since),
  sendMessage: (c, [botId, text, clientNonce, threadId, cardKinds]) =>
    c.sendMessage(botId, text, clientNonce, threadId, cardKinds),
  answerCard: (c, [botId, entryId, answer]) => done(c.answerCard(botId, entryId, answer)),
  interrupt: (c, [botId]) => done(c.interrupt(botId)),
  startFresh: (c, [botId]) => done(c.startFresh(botId)),
  rollBack: (c, [botId, entryId]) => c.rollBack(botId, entryId),
  resumeRun: (c, [botId, runId, cardKinds]) => done(c.resumeRun(botId, runId, cardKinds)),
  react: (c, [botId, entryId, emoji, on]) => c.react(botId, entryId, emoji, on),
  rate: (c, [botId, entryId, vote]) => done(c.rate(botId, entryId, vote)),
  answerApproval: (c, [botId, entryId, decision]) => done(c.answerApproval(botId, entryId, decision)),
  answerChoice: (c, [botId, entryId, answer]) => done(c.answerChoice(botId, entryId, answer)),
  listProviders: (c) => c.listProviders(),
  usage: (c, [days]) => c.usage(days),
  computerStatus: (c) => c.computerStatus(),
  botComputer: (c, [botId]) => c.botComputer(botId),
  listConnectors: (c) => c.listConnectors(),
  connectorCatalog: (c) => c.connectorCatalog(),
  addConnector: (c, [input]) => c.addConnector(input),
  updateConnector: (c, [id, change]) => c.updateConnector(id, change),
  removeConnector: (c, [id]) => done(c.removeConnector(id)),
  refreshConnector: (c, [id]) => c.refreshConnector(id),
  // Group chats (#37).
  listRooms: (c) => c.listRooms(),
  createRoom: (c, [input]) => c.createRoom(input),
  updateRoom: (c, [id, change]) => c.updateRoom(id, change),
  deleteRoom: (c, [id]) => done(c.deleteRoom(id)),
  sendRoomMessage: async (c, [id, text, nonce, kinds]) => (await c.sendRoomMessage(id, text, nonce, kinds)).entryId,
  interruptRoom: (c, [id]) => done(c.interruptRoom(id)),
  answerRoomApproval: (c, [id, entryId, decision]) => done(c.answerRoomApproval(id, entryId, decision)),
  answerRoomChoice: (c, [id, entryId, answer]) => done(c.answerRoomChoice(id, entryId, answer)),
  answerRoomCard: (c, [id, entryId, answer]) => done(c.answerRoomCard(id, entryId, answer)),
  // The vault (#35): passed on as they are; nothing here logs them.
  listVault: (c) => c.listVault(),
  vaultItem: (c, [id]) => c.vaultItem(id),
  addVaultItem: (c, [input]) => c.addVaultItem(input),
  updateVaultItem: (c, [id, input]) => c.updateVaultItem(id, input),
  removeVaultItem: (c, [id]) => done(c.removeVaultItem(id)),
  signInConnector: async (c, [id], d) => {
    const r = await c.signInConnector(id);
    if (!("authorizeUrl" in r)) return { ready: true };
    // The gateway's URL, opened here: the page never names what the browser opens.
    if (!isSignInUrl(r.authorizeUrl)) throw new Error("That app's sign-in page isn't a secure (https) address.");
    await d.openExternal(r.authorizeUrl);
    return { opened: true };
  },
  signOutConnector: (c, [id]) => c.signOutConnector(id),
  listRoutines: (c, [botId]) => c.listRoutines(botId),
  createRoutine: (c, [botId, input]) => c.createRoutine(botId, input),
  updateRoutine: (c, [botId, routineId, change]) => c.updateRoutine(botId, routineId, change),
  deleteRoutine: (c, [botId, routineId]) => done(c.deleteRoutine(botId, routineId)),
  runRoutine: (c, [botId, routineId]) => done(c.runRoutine(botId, routineId)),
  wakeBotComputer: (c, [botId]) => c.wakeBotComputer(botId),
  touchBotComputer: (c, [botId]) => done(c.touchBotComputer(botId)),
  computerSettings: (c) => c.computerSettings(),
  modelRoles: (c) => c.modelRoles(),
  setModelRoles: (c, [change]) => c.setModelRoles(change),
  localStatus: (c) => c.localStatus(),
  localGrants: async (_c, _a, d) => d.local.grants.read(),
  setLocalExecution: async (_c, [execution], d) => d.local.grants.setExecution(execution),
  removeLocalRule: async (_c, [ruleId], d) => {
    if (!d.local.grants.remove(ruleId)) throw new Error("That rule is already gone.");
    return d.local.grants.read();
  },
  answerLocalApproval: async (c, [botId, entryId, decision, card, remember], d) => {
    if (decision.allow) {
      // The helper hears it first: the request this lets through must find the approval there.
      if (!d.local.approve({ approval: entryId, botId, action: card.local })) {
        throw new Error("This computer's helper isn't running, so it can't do this now. Try again in a moment.");
      }
    }
    await c.answerApproval(botId, entryId, decision.allow ? { allow: true } : decision);
    // Only once the gateway took the answer: a card that had expired mustn't leave a standing rule behind.
    const rule = decision.allow && remember ? suggestRule(botId, card.local, card.machine) : undefined;
    if (rule) d.local.grants.add(rule);
    return undefined;
  },
  // The same in a group chat (#37): the helper hears it for the bot that asked, the room's card gets the answer.
  answerRoomLocalApproval: async (c, [roomId, botId, entryId, decision, card, remember], d) => {
    if (decision.allow && !d.local.approve({ approval: entryId, botId, action: card.local })) {
      throw new Error("This computer's helper isn't running, so it can't do this now. Try again in a moment.");
    }
    await c.answerRoomApproval(roomId, entryId, decision.allow ? { allow: true } : decision);
    const rule = decision.allow && remember ? suggestRule(botId, card.local, card.machine) : undefined;
    if (rule) d.local.grants.add(rule);
    return undefined;
  },
  setComputerSettings: (c, [settings]) => c.setComputerSettings(settings),
  search: (c, [query]) => c.search(query),
  listModels: (c, [provider]) => c.listModels(provider),
  testProvider: (c, [provider, baseUrl, cached]) => c.testProvider(provider, baseUrl, cached),
  setKey: (c, [provider, key]) => done(c.setKey(provider, key)),
  deleteKey: (c, [provider]) => done(c.deleteKey(provider)),
};

// Generic over the name, so TypeScript ties each handler to its own argument types (checkCall paired them).
function dispatch<K extends CallName>(client: GatewayClient, call: { name: K; args: Calls[K]["args"] }, deps: IpcDeps) {
  const handler: (client: GatewayClient, args: Calls[K]["args"], deps: IpcDeps) => Promise<Calls[K]["result"]> =
    HANDLERS[call.name];
  return handler(client, call.args, deps);
}

export interface IpcDeps {
  /** Resolves once the gateway is up; rejects if it couldn't be started. */
  gateway: Promise<GatewayClient>;
  connection(): Promise<ConnectionInfo>;
  /** The running app's version. */
  version: string;
  /** Updates (#134): the status, a check, and installing. */
  updates: {
    status(): UpdateStatus;
    check(): Promise<void>;
    /** False when there's no update to install. */
    install(): boolean;
  };
  /** Only frames showing the app's own page may use the API. */
  isOwnPage(url: string): boolean;
  /** Opens a page in the user's browser (a connected app's sign-in, #34). */
  openExternal(url: string): Promise<void>;
  onReady(botCount: number): void;
  settings: {
    get(): AppSettings;
    /** Saves an already-checked change, applies it, tells every window; returns the full settings. */
    set(patch: Partial<AppSettings>): AppSettings;
  };
  /** Where the bots run (issue 161): signs in or switches, then restarts the app. */
  where: {
    choose(choice: WhereChoice): Promise<{ ok: true } | { ok: false; error: string }>;
  };
  /** This computer's side of the local executor (#31): its rules, and passing approvals to its helper. */
  local: {
    grants: GrantStore;
    /** False when there's no helper running to tell. */
    approve(note: ApprovalNote): boolean;
  };
}

export function registerIpc(deps: IpcDeps): void {
  const trusted = (event: IpcMainEvent | IpcMainInvokeEvent) => {
    const url = event.senderFrame?.url;
    return url !== undefined && deps.isOwnPage(url);
  };

  ipcMain.handle(CHANNELS.connection, (event) => {
    if (!trusted(event)) throw new Error("Refused: not the app's page");
    return deps.connection();
  });

  ipcMain.handle(CHANNELS.version, (event) => {
    if (!trusted(event)) throw new Error("Refused: not the app's page");
    return deps.version;
  });

  ipcMain.handle(CHANNELS.updatesGet, (event) => {
    if (!trusted(event)) throw new Error("Refused: not the app's page");
    return deps.updates.status();
  });

  ipcMain.handle(CHANNELS.updatesCheck, (event) => {
    if (!trusted(event)) throw new Error("Refused: not the app's page");
    return deps.updates.check();
  });

  ipcMain.handle(CHANNELS.updatesInstall, (event) => {
    if (!trusted(event)) throw new Error("Refused: not the app's page");
    return deps.updates.install();
  });

  ipcMain.handle(CHANNELS.call, async (event, name: unknown, args: unknown): Promise<CallResult<unknown>> => {
    if (!trusted(event)) return { ok: false, error: { message: "Refused: not the app's page", status: 403 } };
    const call = checkCall(name, args);
    if (typeof call === "string") return { ok: false, error: { message: call, status: 400 } };
    try {
      return { ok: true, value: await dispatch(await deps.gateway, call, deps) };
    } catch (err) {
      const status = err instanceof GatewayError ? err.status : 0;
      return { ok: false, error: { message: err instanceof Error ? err.message : String(err), status } };
    }
  });

  const streams = new Map<string, AbortController>();
  const watched = new Set<number>();
  const key = (sender: WebContents, id: string) => `${sender.id}:${id}`;

  ipcMain.on(CHANNELS.streamOpen, (event, raw: unknown) => {
    if (!trusted(event)) return;
    const open = checkStreamOpen(raw);
    if (!open) return;
    const sender = event.sender;
    const k = key(sender, open.id);
    streams.get(k)?.abort();
    const controller = new AbortController();
    streams.set(k, controller);

    // A reloaded or closed window can't close its streams itself.
    if (!watched.has(sender.id)) {
      watched.add(sender.id);
      const id = sender.id;
      const closeAll = () => {
        for (const [k2, c] of streams) if (k2.startsWith(`${id}:`)) c.abort();
      };
      sender.on("destroyed", () => {
        closeAll();
        watched.delete(id);
      });
      // A reload or new page drops the renderer's listeners. A hash or history change (isInPlace) keeps them.
      sender.on("did-start-navigation", (_e, _url, isInPlace, isMainFrame) => {
        if (isMainFrame && !isInPlace) closeAll();
      });
    }

    const send = (e: StreamEvent) => {
      if (!sender.isDestroyed() && !controller.signal.aborted) sender.send(CHANNELS.streamEvent, open.id, e);
    };
    const common = {
      signal: controller.signal,
      onState: (state: StreamState) => send({ kind: "state", state }),
      onError: (err: unknown) => {
        // The renderer shows transcript drops; nobody would see activity drops, so they're logged here.
        if (open.topic === "activity") console.warn("activity stream dropped; reconnecting", err);
        send({ kind: "error", message: err instanceof Error ? err.message : String(err) });
      },
    };
    const what = open.topic === "activity" ? "activity stream" : `transcript stream for ${open.botId}`;
    deps.gateway
      .then((client) =>
        open.topic === "activity"
          ? client.activity({ ...common, onActivity: (bots) => send({ kind: "activity", bots }) })
          : client.subscribe(open.botId, {
              ...common,
              since: open.since,
              ...(open.room ? { room: true } : {}),
              onEntry: (entry) => send({ kind: "entry", entry }),
            }),
      )
      .then(
        () => send({ kind: "ended" }),
        (err: unknown) => {
          console.error(`${what} stopped`, err);
          send({ kind: "ended", error: err instanceof Error ? err.message : String(err) });
        },
      )
      .finally(() => {
        if (streams.get(k) === controller) streams.delete(k);
      });
  });

  ipcMain.on(CHANNELS.streamClose, (event, id: unknown) => {
    if (!trusted(event) || typeof id !== "string") return;
    const k = key(event.sender, id);
    streams.get(k)?.abort();
    streams.delete(k);
  });

  ipcMain.on(CHANNELS.ready, (event, botCount: unknown) => {
    if (trusted(event) && Number.isInteger(botCount)) deps.onReady(botCount as number);
  });

  ipcMain.handle(CHANNELS.settingsGet, (event) => {
    if (!trusted(event)) throw new Error("Refused: not the app's page");
    return deps.settings.get();
  });

  ipcMain.handle(CHANNELS.whereChoose, async (event, raw: unknown) => {
    if (!trusted(event)) return { ok: false, error: "Refused: not the app's page" };
    const choice = checkWhereChoice(raw);
    if (!choice) return { ok: false, error: "That isn't a choice the app knows." };
    return deps.where.choose(choice);
  });

  ipcMain.handle(CHANNELS.settingsSet, (event, raw: unknown) => {
    if (!trusted(event)) throw new Error("Refused: not the app's page");
    const patch = checkSettingsPatch(raw);
    if (!patch) throw new Error("Not a valid settings change");
    return deps.settings.set(patch);
  });
}
