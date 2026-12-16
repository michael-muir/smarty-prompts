// Every gateway call by name, run on a GatewayClient (issue 175): shared by the desktop's main process and the web
// shell. The few that need the desktop itself (this computer's helper and rules, opening a browser) aren't here.
import type { CallName, Calls } from "../../contracts/src/gateway-calls.ts";
import type { GatewayClient } from "./gateway-client.ts";

/** Calls only the desktop can make: they reach this computer, not the gateway. */
export const DESKTOP_CALLS = [
  "signInConnector",
  "localGrants",
  "setLocalExecution",
  "removeLocalRule",
  "answerLocalApproval",
  "answerRoomLocalApproval",
] as const;
export type DesktopCall = (typeof DESKTOP_CALLS)[number];
export type ClientCall = Exclude<CallName, DesktopCall>;

export type ClientCalls = {
  /** `signal` stops the call (its fetch, and the gateway's work); handlers that can take long pass it on. */
  [K in ClientCall]: (
    client: GatewayClient,
    args: Calls[K]["args"],
    signal?: AbortSignal,
  ) => Promise<Calls[K]["result"]>;
};

/** A call with no result sends `undefined` back. */
const done = (p: Promise<void>): Promise<undefined> => p.then(() => undefined);

export const CLIENT_CALLS: ClientCalls = {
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
  // Bridges (#318): passed on as they are; nothing here logs them, since addBridge carries tokens.
  listBridges: (c) => c.listBridges(),
  addBridge: (c, [input]) => c.addBridge(input),
  updateBridge: (c, [id, change]) => c.updateBridge(id, change),
  setBridgeShared: (c, [id, shared]) => c.setBridgeShared(id, shared),
  checkBridge: (c, [id]) => c.checkBridge(id),
  removeBridge: (c, [id]) => done(c.removeBridge(id)),
  linkBridgeChat: (c, [id, chatId, link]) => c.linkBridgeChat(id, chatId, link),
  unlinkBridgeChat: (c, [id, chatId]) => c.unlinkBridgeChat(id, chatId),
  listBridgeApps: (c) => c.listBridgeApps(),
  linkSignal: (c, [config]) => c.linkSignal(config),
  // Mailboxes (#280): passed on as they are; nothing here logs them.
  listMailboxes: (c) => c.listMailboxes(),
  addMailbox: (c, [input]) => c.addMailbox(input),
  checkMailbox: (c, [id]) => c.checkMailbox(id),
  removeMailbox: (c, [id]) => done(c.removeMailbox(id)),
  setMailboxSmtp: (c, [id, smtp]) => c.setMailboxSmtp(id, smtp),
  signOutConnector: (c, [id]) => c.signOutConnector(id),
  listRoutines: (c, [botId]) => c.listRoutines(botId),
  createRoutine: (c, [botId, input]) => c.createRoutine(botId, input),
  updateRoutine: (c, [botId, routineId, change]) => c.updateRoutine(botId, routineId, change),
  deleteRoutine: (c, [botId, routineId]) => done(c.deleteRoutine(botId, routineId)),
  runRoutine: (c, [botId, routineId]) => done(c.runRoutine(botId, routineId)),
  listLibrary: (c, [botId]) => c.listLibrary(botId),
  pinLibraryItem: (c, [botId, itemId, pinned]) => c.pinLibraryItem(botId, itemId, pinned),
  shareLibraryItem: (c, [botId, itemId]) => c.shareLibraryItem(botId, itemId),
  setLibraryNetwork: (c, [botId, itemId, on]) => c.setLibraryNetwork(botId, itemId, on),
  makeLibraryPublic: (c, [botId, itemId]) => c.makeLibraryPublic(botId, itemId),
  revokeLibraryPublic: (c, [botId, itemId]) => c.revokeLibraryPublic(botId, itemId),
  libraryContent: (c, [botId, itemId]) => c.libraryContent(botId, itemId),
  viewLibraryItem: (c, [botId, itemId]) => c.viewLibraryItem(botId, itemId),
  listTasks: (c, [botId]) => c.listTasks(botId),
  setTaskState: (c, [botId, taskId, state]) => c.setTaskState(botId, taskId, state),
  listMemories: (c) => c.listMemories(),
  updateMemory: (c, [id, change]) => c.updateMemory(id, change),
  deleteMemory: (c, [id]) => done(c.deleteMemory(id)),
  setBotMemory: (c, [botId, enabled]) => done(c.setBotMemory(botId, enabled)),
  team: (c) => c.team(),
  createInvite: (c) => c.createInvite(),
  invite: (c, [request]) => c.invite(request),
  updateTeam: (c, [change]) => c.updateTeam(change),
  transferOwnership: (c, [userId]) => c.transferOwnership(userId),
  revokeInvite: (c, [id]) => done(c.revokeInvite(id)),
  inviteLink: (c, [id]) => c.inviteLink(id),
  removePerson: (c, [id]) => done(c.removePerson(id)),
  setPersonRole: (c, [id, role]) => c.setPersonRole(id, role),
  botSecretNames: (c, [botId]) => c.botSecretNames(botId),
  addBotToTeam: (c, [botId, keepSecrets]) => c.addBotToTeam(botId, keepSecrets),
  listProposals: (c, [botId]) => c.listProposals(botId),
  decideProposal: (c, [botId, proposalId, decision]) => done(c.decideProposal(botId, proposalId, decision)),
  promoteMemories: (c, [botId, factIds]) => c.promoteMemories(botId, factIds),
  teamMemories: (c, [botId]) => c.teamMemories(botId),
  demoteMemories: (c, [botId, factIds]) => c.demoteMemories(botId, factIds),
  deleteTeamMemory: (c, [botId, factId]) => done(c.deleteTeamMemory(botId, factId)),
  setBotSharing: (c, [botId, visibility]) => c.setBotSharing(botId, visibility),
  setComputerSharing: (c, [botId, visibility]) => c.setComputerSharing(botId, visibility),
  listSkills: (c) => c.listSkills(),
  getSkill: (c, [slug]) => c.getSkill(slug),
  updateSkill: (c, [slug, draft]) => c.updateSkill(slug, draft),
  deleteSkill: (c, [slug]) => done(c.deleteSkill(slug)),
  wakeBotComputer: (c, [botId]) => c.wakeBotComputer(botId),
  touchBotComputer: (c, [botId]) => done(c.touchBotComputer(botId)),
  computerSettings: (c) => c.computerSettings(),
  gatewaySettings: (c) => c.gatewaySettings(),
  sandboxes: (c) => c.sandboxes(),
  setSandboxKey: (c, [vendor, key]) => done(c.setSandboxKey(vendor, key)),
  removeSandboxKey: (c, [vendor]) => done(c.removeSandboxKey(vendor)),
  botSandbox: (c, [botId]) => c.botSandbox(botId),
  setBotSandbox: (c, [botId, provider]) => c.setBotSandbox(botId, provider),
  voiceSettings: (c) => c.voiceSettings(),
  setVoiceSettings: (c, [change]) => done(c.setVoiceSettings(change).then(() => undefined)),
  checkVoice: (c, [addresses]) => c.checkVoice(addresses),
  setVoiceKey: (c, [key]) => done(c.setVoiceKey(key)),
  removeVoiceKey: (c) => done(c.removeVoiceKey()),
  voiceVoices: (c) => c.voiceVoices(),
  voiceLanguages: (c) => c.voiceLanguages(),
  transcribe: (c, [audio, mimeType, language]) => c.transcribe(audio, mimeType, language),
  speak: (c, [text, botId, voice, speed]) => c.speak(text, botId, voice, speed),
  voiceTurn: (c, [botId, audio, mimeType, language]) => c.voiceTurn(botId, audio, mimeType, language),
  teachInfo: (c, [botId]) => c.teachInfo(botId),
  teachDraft: (c, [botId, frames, mimeType, seconds, note], signal) =>
    c.teachDraft(botId, frames, mimeType, seconds, note, signal),
  teachSave: (c, [botId, skill]) => c.teachSave(botId, skill),
  modelRoles: (c) => c.modelRoles(),
  // Connected apps from every source (#171-#173).
  integrationSources: (c) => c.integrationSources(),
  integrationCatalog: (c, [query, category]) => c.integrationCatalog(query, category),
  integrationConnections: (c) => c.integrationConnections(),
  connectIntegration: (c, [app, account]) => c.connectIntegration(app, account),
  removeIntegration: (c, [provider, id]) => done(c.removeIntegration(provider, id)),
  signInIntegrationAgain: (c, [provider, id]) => c.signInIntegrationAgain(provider, id),
  startDeviceSignIn: (c, [provider, id]) => c.startDeviceSignIn(provider, id),
  deviceSignInStatus: (c, [provider, id]) => c.deviceSignInStatus(provider, id),
  setIntegrationBots: (c, [provider, id, bots]) => c.setIntegrationBots(provider, id, bots),
  setIntegrationShared: (c, [provider, id, shared]) => c.setIntegrationShared(provider, id, shared),
  setComposioKey: (c, [key]) => done(c.setComposioKey(key)),
  setPipedreamKeys: (c, [keys]) => done(c.setPipedreamKeys(keys)),
  removeIntegrationKey: (c, [which]) => done(c.removeIntegrationKey(which)),
  setModelRoles: (c, [change]) => c.setModelRoles(change),
  localStatus: (c) => c.localStatus(),
  setComputerSettings: (c, [settings]) => c.setComputerSettings(settings),
  setGatewaySettings: (c, [change]) => c.setGatewaySettings(change),
  search: (c, [query]) => c.search(query),
  listModels: (c, [provider]) => c.listModels(provider),
  testProvider: (c, [provider, baseUrl, cached]) => c.testProvider(provider, baseUrl, cached),
  setKey: (c, [provider, key]) => done(c.setKey(provider, key)),
  deleteKey: (c, [provider]) => done(c.deleteKey(provider)),
};

export const isClientCall = (name: CallName): name is ClientCall =>
  !(DESKTOP_CALLS as readonly string[]).includes(name);

/** Runs one call; generic over the name, so each handler is tied to its own argument types. */
export function runCall<K extends ClientCall>(
  client: GatewayClient,
  name: K,
  args: Calls[K]["args"],
  signal?: AbortSignal,
): Promise<Calls[K]["result"]> {
  const handler: (client: GatewayClient, args: Calls[K]["args"], signal?: AbortSignal) => Promise<Calls[K]["result"]> =
    CLIENT_CALLS[name];
  return handler(client, args, signal);
}
