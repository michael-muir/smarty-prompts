// Captures the core screens at the reference size and writes a side-by-side report. Not the app's entry point.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, ipcMain, Menu, nativeTheme } from "electron";
import type { BotPatch } from "../../../packages/client/src/gateway-client.ts";
import { type AppSettings, checkSettingsPatch, DEFAULT_SETTINGS } from "../../../packages/contracts/src/settings.ts";
import { CHANNELS, checkCall, checkStreamOpen } from "../shared/ipc.ts";
import { ownPageCheck } from "./own-page.ts";
import { frameOptions, platformFor } from "./platform/index.ts";
import {
  CAPTURE_HEIGHT,
  CAPTURE_WIDTH,
  REVIEW_ACTIVITY,
  REVIEW_BOTS,
  REVIEW_BRIDGE_APPS,
  REVIEW_BRIDGES,
  REVIEW_CATALOG,
  REVIEW_CONNECTORS,
  REVIEW_EMAIL_APP,
  REVIEW_EMAIL_BRIDGE,
  REVIEW_EMAIL_ROUTINE,
  REVIEW_INTEGRATION_CONNECTIONS,
  REVIEW_INTEGRATION_SOURCES,
  REVIEW_INVITE,
  REVIEW_LANGUAGES,
  REVIEW_LIBRARY,
  REVIEW_MAILBOXES,
  REVIEW_MEMORIES,
  REVIEW_MODELS,
  REVIEW_NEW_APP_BRIDGES,
  REVIEW_PAGE,
  REVIEW_PROPOSALS,
  REVIEW_PROVIDERS,
  REVIEW_ROLES,
  REVIEW_ROOMS,
  REVIEW_ROUTINES,
  REVIEW_SANDBOXES,
  REVIEW_SEND_MAILBOXES,
  REVIEW_SHARE_BOTS,
  REVIEW_SIGNAL_QR,
  REVIEW_SKILLS,
  REVIEW_TASKS,
  REVIEW_TEACH_DRAFT,
  REVIEW_TEACH_INFO,
  REVIEW_TEAM,
  REVIEW_TEAM_BOTS,
  REVIEW_TEAM_FACTS,
  REVIEW_TEST,
  REVIEW_USAGE_BY_PERSON,
  REVIEW_VAULT,
  REVIEW_VAULT_DETAILS,
  REVIEW_VOICE_SETTINGS,
  REVIEW_VOICES,
  type ReviewScene,
  type ReviewStep,
  SCENES,
  TEACH_SCENES,
} from "./review-fixtures.ts";
import { windowBackground } from "./window-theme.ts";

const here = dirname(fileURLToPath(import.meta.url));
const rendererFile = join(here, "../renderer/index.html");
const preloadFile = join(here, "../preload/index.cjs");
const repoRoot = join(here, "../../..");
/** REVIEW_THEME=light captures the light theme, into review/out/light (#24). Dark is the reference's theme. */
const theme = process.env.REVIEW_THEME === "light" ? "light" : "dark";
const outDir = theme === "light" ? join(repoRoot, "review", "out", "light") : join(repoRoot, "review", "out");
const captureDir = join(outDir, "captures");
/** The reference shots, as the report (in outDir) links to them. */
const referenceDir = relative(outDir, join(repoRoot, "reference", "screens"))
  .split(sep)
  .join("/");

// A retina display would capture at 2× and no longer match the 1040×760 reference shots.
app.commandLine.appendSwitch("force-device-scale-factor", "1");

const isOwnPage = ownPageCheck(undefined, rendererFile);
let scene: ReviewScene = SCENES[0];
let settings: AppSettings = freshSettings();

function freshSettings(): AppSettings {
  return { ...DEFAULT_SETTINGS, theme, onboarded: scene.onboarded };
}

function answer(name: string, args: readonly unknown[]): unknown {
  if (name === "listBots")
    return scene.id === "panel-share-secrets" || scene.id === "panel-team-add"
      ? REVIEW_SHARE_BOTS
      : scene.id === "panel-team-bot" || scene.id === "settings-team"
        ? REVIEW_TEAM_BOTS
        : REVIEW_BOTS;
  if (name === "listProposals") return REVIEW_PROPOSALS;
  if (name === "teamMemories") return REVIEW_TEAM_FACTS;
  if (name === "addBotToTeam") return REVIEW_TEAM_BOTS[0];
  if (name === "listProviders") return REVIEW_PROVIDERS;
  if (name === "listModels") return REVIEW_MODELS;
  if (name === "testProvider") return REVIEW_TEST;
  if (name === "transcript") return scene.entries;
  if (name === "updateBot") {
    const [botId, patch] = args as [string, BotPatch];
    const bot = REVIEW_BOTS.find((b) => b.id === botId);
    if (!bot) throw new Error(`No bot ${botId}`);
    return { ...bot, ...patch };
  }
  if (name === "sendMessage") return "review-entry";
  if (name === "rollBack") return "";
  if (name === "react") return [];
  if (name === "search") return { previews: [], messages: [] };
  if (name === "botComputer") return { kind: "folder" };
  if (name === "listConnectors") return REVIEW_CONNECTORS;
  if (name === "modelRoles") return REVIEW_ROLES;
  // Only the voice scenes have voice (#36): elsewhere it's off, so earlier captures don't change.
  if (name === "voiceLanguages")
    if (scene.id === "voice" || scene.id === "language" || scene.id === "settings-voice") return REVIEW_LANGUAGES;
    else throw new Error("Voice isn't available here.");
  if (name === "voiceVoices") return REVIEW_VOICES;
  if (name === "voiceSettings") return REVIEW_VOICE_SETTINGS;
  // Only the sandbox scenes offer a choice (#170): elsewhere the panel and Settings stay as they were.
  if (name === "sandboxes")
    if (scene.id === "bot-sandbox" || scene.id === "settings-sandboxes") return REVIEW_SANDBOXES;
    else throw new Error("There are no sandboxes here.");
  if (name === "botSandbox") return "docker";
  // Only the teach scenes can teach (#264): elsewhere the composer has no + button, so earlier captures don't change.
  if (name === "teachInfo")
    if (TEACH_SCENES.includes(scene.id)) return REVIEW_TEACH_INFO;
    else throw new Error("Teaching tasks isn't available here.");
  if (name === "teachDraft") return REVIEW_TEACH_DRAFT;
  // Only the integrations scene shows them: elsewhere the section stays empty, so earlier captures don't change.
  if (name === "integrationSources")
    return scene.id.startsWith("settings-integrations") ? REVIEW_INTEGRATION_SOURCES : undefined;
  if (name === "integrationConnections") return REVIEW_INTEGRATION_CONNECTIONS;
  if (name === "connectorCatalog") return REVIEW_CATALOG;
  if (name === "listVault") return REVIEW_VAULT;
  if (name === "listRooms") return REVIEW_ROOMS;
  if (name === "vaultItem") {
    const [id] = args as [string];
    const item = REVIEW_VAULT.find((i) => i.id === id);
    if (!item) throw new Error(`No vault item ${id}`);
    return { item, details: REVIEW_VAULT_DETAILS[id] ?? {} };
  }
  // Only their scenes have tasks or Library items (#263): elsewhere the panel stays as it was.
  if (name === "listTasks") return scene.id === "panel-tasks" ? REVIEW_TASKS : [];
  if (name === "listLibrary") {
    if (scene.id === "page-viewer-sharing") return REVIEW_LIBRARY.map((i) => ({ ...i, network: { by: "you", at: 0 } }));
    return scene.id === "page-viewer" ? REVIEW_LIBRARY : [];
  }
  if (name === "libraryContent") return REVIEW_PAGE;
  // The real viewer loads a gateway URL; the review has no gateway, so its frame stays empty.
  if (name === "viewLibraryItem") return "about:blank";
  if (name === "shareLibraryItem") return { url: "/api/v1/library/smarty/lib-report", reachable: false };
  // The Sharing switches (#274): the review answers without a gateway, as the item would come back.
  if (name === "setLibraryNetwork" || name === "revokeLibraryPublic") {
    const [, id] = args as [string, string];
    const item = REVIEW_LIBRARY.find((i) => i.id === id);
    if (!item) throw new Error(`No Library item ${id}`);
    return item;
  }
  // Only the memory and skills scenes have them (#262): elsewhere their Settings pages stay hidden, as before.
  const knowledge = scene.id === "settings-memory" || scene.id === "settings-skills";
  if (name === "listSkills" || name === "listMemories" || name === "getSkill") {
    if (!knowledge) throw new Error("Memory and skills aren't available here.");
    if (name === "listMemories") return REVIEW_MEMORIES;
    if (name === "listSkills") return REVIEW_SKILLS.map(({ instructions: _, ...s }) => s);
    const [slug] = args as [string];
    const skill = REVIEW_SKILLS.find((s) => s.slug === slug);
    if (!skill) throw new Error(`No skill ${slug}`);
    return skill;
  }
  // The team (#286): only the team scene has one; elsewhere the app is in local mode, as before.
  if (name === "team")
    return scene.id === "settings-team" ||
      scene.id === "settings-team-invite" ||
      scene.id === "settings-usage-person" ||
      scene.id === "panel-team-add" ||
      scene.id === "panel-team-bot" ||
      scene.id === "panel-share-secrets" ||
      scene.id === "settings-integrations-team" ||
      scene.id === "bridge-share-team"
      ? REVIEW_TEAM
      : { me: null, people: [], invites: [] };
  if (name === "createInvite") return REVIEW_INVITE;
  if (name === "invite") return [REVIEW_INVITE];
  if (name === "updateTeam") return { name: REVIEW_TEAM.name ?? "", settings: REVIEW_TEAM.settings };
  if (name === "transferOwnership") return REVIEW_TEAM.people[1];
  if (name === "listRoutines") {
    const [botId] = args as [string?];
    // The email routine only in its scene (#282), so earlier captures don't change.
    const all = scene.id === "routine-email" ? [REVIEW_EMAIL_ROUTINE, ...REVIEW_ROUTINES] : REVIEW_ROUTINES;
    return all.filter((r) => botId === undefined || r.botId === botId);
  }
  // Whether each can send (#387) only in the scenes about it, so earlier captures don't change.
  if (name === "listMailboxes")
    return scene.id === "mailbox-smtp" || scene.id === "bridge-add-email" || scene.id.startsWith("settings-team")
      ? REVIEW_SEND_MAILBOXES
      : REVIEW_MAILBOXES;
  if (name === "setMailboxSmtp") {
    const [id, smtp] = args as [string, { smtpHost: string; smtpPort?: number }];
    const m = REVIEW_SEND_MAILBOXES.find((x) => x.id === id);
    return m ? { ...m, ...smtp, canSend: smtp.smtpHost !== "" } : undefined;
  }
  // Bridges (#326) only in their scenes: elsewhere the chat header stays as it was captured.
  if (name === "listBridges") {
    if (!scene.id.includes("bridge")) return [];
    // On the team (issue 339), Mia owns Team Slack and has shared it, so her switch shows and is on.
    if (scene.id === "bridge-share-team")
      return REVIEW_BRIDGES.map((b) =>
        b.id === "br-slack" ? { ...b, ownerId: REVIEW_TEAM.me?.id ?? null, visibility: "team" as const } : b,
      );
    // Chats people wrote in that aren't linked yet (issue 344), to pick instead of typing an id.
    if (scene.id === "bridge-recent-chats")
      return REVIEW_BRIDGES.map((b) =>
        b.id === "br-slack"
          ? {
              ...b,
              recentChats: [
                { chatId: "C0789IJKL", chatName: "#design", userName: "Sam", lastSeen: Date.now() - 4 * 60_000 },
                { chatId: "D0999MNOP", userName: "Alex", lastSeen: Date.now() - 2 * 3_600_000 },
              ],
            }
          : b,
      );
    // WhatsApp and Matrix (#357) only in their scenes, after the Phase 10 ones.
    if (scene.id === "bridge-whatsapp" || scene.id === "bridge-matrix")
      return [...REVIEW_BRIDGES, ...REVIEW_NEW_APP_BRIDGES];
    // Email (#387) only in its scene.
    if (scene.id === "bridge-email") return [...REVIEW_BRIDGES, REVIEW_EMAIL_BRIDGE];
    return REVIEW_BRIDGES;
  }
  // The Phase 11 apps (#357) only where a scene adds one: elsewhere the dialog keeps the four, as captured before.
  // Email (#387) only in its own add scene.
  if (name === "listBridgeApps") {
    if (scene.id === "bridge-add-email") return [...REVIEW_BRIDGE_APPS, REVIEW_EMAIL_APP];
    return scene.id.startsWith("bridge-add-") ? REVIEW_BRIDGE_APPS : undefined;
  }
  if (name === "linkSignal") return { qr: REVIEW_SIGNAL_QR };
  // Containers, so the capture shows the Computer page's sleep setting as in the reference.
  if (name === "computerStatus") return { mode: "container", runtime: "podman" };
  if (name === "computerSettings") return { sleepAfterMinutes: 30 };
  if (name === "gatewaySettings") return { resumeAfterRestart: true };
  if (name === "localStatus")
    return { online: true, machine: { name: "Workstation", platform: "win32", shell: "PowerShell" } };
  if (name === "localGrants") {
    return {
      execution: "ask",
      rules: [
        {
          id: "r1",
          botId: "*",
          kind: "exec",
          match: "git *",
          decision: "allow",
          createdAt: "2026-11-28T10:00:00.000Z",
        },
        {
          id: "r2",
          botId: "*",
          kind: "exec",
          match: "rm *",
          decision: "refused",
          createdAt: "2026-11-27T10:00:00.000Z",
        },
      ],
    };
  }
  if (name === "usage") {
    const zero = { inputTokens: 0, outputTokens: 0, costUsd: 0, runs: 0 };
    if (scene.id !== "settings-usage-person")
      return { from: "", to: "", days: [], bots: [], byPerson: [], total: zero, costReported: false };
    const total = { inputTokens: 290_400, outputTokens: 66_600, costUsd: 2.87, runs: 63 };
    const days = Array.from({ length: 7 }, (_, i) => ({
      date: `2026-12-0${i + 1}`,
      ...zero,
      inputTokens: 20_000 + i * 9_000,
      outputTokens: 5_000 + i * 2_000,
      runs: 5 + i,
    }));
    return {
      from: "2026-12-01",
      to: "2026-12-07",
      days,
      bots: [],
      byPerson: REVIEW_USAGE_BY_PERSON,
      total,
      costReported: true,
    };
  }
  if (name === "createBot") {
    const [input] = args as [{ name: string; avatar?: { shape: string; color: string } }];
    return { id: "review-new", provider: "fake", avatar: { shape: "circle", color: "green" }, ...input };
  }
  return undefined;
}

// Electron runs this file on its own, not the app folder, so app.getVersion() would be Electron's: read the app's.
function readReviewVersion(): string {
  const file = new URL("../../package.json", import.meta.url);
  try {
    const pkg: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (typeof pkg === "object" && pkg !== null && "version" in pkg && typeof pkg.version === "string") {
      return pkg.version;
    }
    console.warn(`review: ${file.href} has no version`);
  } catch (err) {
    console.warn(`review: couldn't read the app's version from ${file.href}`, err);
  }
  return "";
}

function registerFixtures(): void {
  const trusted = (url: string | undefined) => url !== undefined && isOwnPage(url);

  ipcMain.handle(CHANNELS.connection, (event) => {
    if (!trusted(event.senderFrame?.url)) throw new Error("Refused: not the app's page");
    return { ok: true, url: "review://local", spawned: false };
  });

  ipcMain.handle(CHANNELS.version, (event) => {
    if (!trusted(event.senderFrame?.url)) throw new Error("Refused: not the app's page");
    return readReviewVersion();
  });

  ipcMain.handle(CHANNELS.updatesGet, (event) => {
    if (!trusted(event.senderFrame?.url)) throw new Error("Refused: not the app's page");
    return scene.update ?? { state: "idle" };
  });
  // The review never checks or installs: the buttons only have to be there.
  for (const channel of [CHANNELS.updatesCheck, CHANNELS.updatesInstall]) {
    ipcMain.handle(channel, (event) => {
      if (!trusted(event.senderFrame?.url)) throw new Error("Refused: not the app's page");
    });
  }

  ipcMain.handle(CHANNELS.call, (event, name: unknown, args: unknown) => {
    if (!trusted(event.senderFrame?.url)) {
      return { ok: false, error: { message: "Refused: not the app's page", status: 403 } };
    }
    const call = checkCall(name, args);
    if (typeof call === "string") return { ok: false, error: { message: call, status: 400 } };
    try {
      return { ok: true, value: answer(call.name, call.args) };
    } catch (err) {
      return { ok: false, error: { message: err instanceof Error ? err.message : String(err), status: 0 } };
    }
  });

  ipcMain.handle(CHANNELS.settingsGet, (event) => {
    if (!trusted(event.senderFrame?.url)) throw new Error("Refused: not the app's page");
    return settings;
  });

  ipcMain.handle(CHANNELS.settingsSet, (event, raw: unknown) => {
    if (!trusted(event.senderFrame?.url)) throw new Error("Refused: not the app's page");
    const patch = checkSettingsPatch(raw);
    if (!patch) throw new Error("Not a valid settings change");
    settings = { ...settings, ...patch };
    return settings;
  });

  ipcMain.on(CHANNELS.streamOpen, (event, raw: unknown) => {
    if (!trusted(event.senderFrame?.url)) return;
    const open = checkStreamOpen(raw);
    if (!open) return;
    const send = (payload: unknown) => event.sender.send(CHANNELS.streamEvent, open.id, payload);
    if (open.topic === "activity") send({ kind: "activity", bots: scene.activity ?? REVIEW_ACTIVITY });
    else for (const entry of scene.entries) send({ kind: "entry", entry });
    send({ kind: "state", state: "live" });
  });

  // Teach a task (#264): a pretend recording, one blank frame, nothing written to disk.
  ipcMain.handle(CHANNELS.teachStart, () => {});
  ipcMain.handle(CHANNELS.teachStop, () => ({ frames: [new Uint8Array([0])], mimeType: "image/jpeg", seconds: 42 }));
  ipcMain.handle(CHANNELS.teachDiscard, () => {});

  ipcMain.on(CHANNELS.ready, () => {});
}

const STILL = "*, *::before, *::after { animation: none !important; transition: none !important; }";

async function evalIn(win: BrowserWindow, source: string): Promise<unknown> {
  return win.webContents.executeJavaScript(source, true);
}

async function until(win: BrowserWindow, source: string, label: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const ok = await evalIn(win, source);
    if (ok === true) return;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const present = (selector: string) =>
  `document.querySelector(${JSON.stringify(selector)}) !== null && document.fonts.status === "loaded"`;

/** Clicks the enabled button whose label is exactly `text`. A renamed button fails the scene. */
function clickScript(text: string): string {
  const label = JSON.stringify(text);
  return `(() => {
    const btn = [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === ${label} && !b.disabled);
    if (!btn) return false;
    btn.click();
    return true;
  })()`;
}

function pressScript(selector: string): string {
  const target = JSON.stringify(selector);
  return `(() => {
    const el = document.querySelector(${target});
    if (!el) return false;
    el.click();
    return true;
  })()`;
}

function longPressScript(selector: string): string {
  const target = JSON.stringify(selector);
  return `(() => {
    const el = document.querySelector(${target});
    if (!el) return false;
    const box = el.getBoundingClientRect();
    const at = { bubbles: true, cancelable: true, pointerType: "touch", isPrimary: true, clientX: box.left + 8, clientY: box.top + 8 };
    el.dispatchEvent(new PointerEvent("pointerdown", at));
    return true;
  })()`;
}

function scrollScript(selector: string): string {
  const target = JSON.stringify(selector);
  return `(() => {
    const el = document.querySelector(${target});
    if (!el) return false;
    el.scrollIntoView({ block: "start" });
    return true;
  })()`;
}

function menuScript(selector: string): string {
  const target = JSON.stringify(selector);
  return `(() => {
    const el = document.querySelector(${target});
    if (!el) return false;
    el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    return true;
  })()`;
}

/** Sets a form control's value through its prototype's setter, so React sees the change, then fires its events. */
function fillScript(selector: string, value: string): string {
  return `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement)) return false;
    const proto =
      el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : el instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  })()`;
}

async function runStep(win: BrowserWindow, step: ReviewStep): Promise<void> {
  if (step.kind === "settings") {
    win.webContents.send(CHANNELS.settingsOpen);
    return;
  }
  if (step.kind === "fill") {
    await until(win, fillScript(step.selector, step.value), step.selector);
    return;
  }
  if (step.kind === "wait") {
    await until(win, present(step.selector), step.selector);
    return;
  }
  const attempt =
    step.kind === "click"
      ? clickScript(step.text)
      : step.kind === "press"
        ? pressScript(step.selector)
        : step.kind === "longpress"
          ? longPressScript(step.selector)
          : step.kind === "scroll"
            ? scrollScript(step.selector)
            : menuScript(step.selector);
  const label = step.kind === "click" ? step.text : step.selector;
  await until(win, attempt, label);
}

async function captureScene(
  win: BrowserWindow,
  current: ReviewScene,
): Promise<{ file: string; width: number; height: number }> {
  scene = current;
  settings = freshSettings();
  const size = current.size ?? { width: CAPTURE_WIDTH, height: CAPTURE_HEIGHT };
  const [w, h] = win.getContentSize();
  if (w !== size.width || h !== size.height) win.setContentSize(size.width, size.height);
  await win.loadFile(rendererFile);
  await win.webContents.insertCSS(STILL);
  await until(win, present(current.start), current.start);
  for (const step of current.steps) await runStep(win, step);
  await until(win, present(current.until), current.until);
  await evalIn(win, "new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  const image = await win.webContents.capturePage({ x: 0, y: 0, width: size.width, height: size.height });
  const got = image.getSize();
  const file = join(captureDir, `${current.id}.png`);
  writeFileSync(file, image.toPNG());
  return { file: `${current.id}.png`, width: got.width, height: got.height };
}

interface Shot {
  scene: ReviewScene;
  image: string | null;
  width: number;
  height: number;
  error: string | null;
}

function esc(value: string): string {
  return value.replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char] ?? char);
}

function report(shots: readonly Shot[]): string {
  const cards = shots
    .map((shot) => {
      const ref = shot.scene.reference
        ? `<figure><figcaption>Reference</figcaption><img src="${referenceDir}/${esc(shot.scene.reference)}" alt=""></figure>`
        : `<figure><figcaption>Reference</figcaption><p class="missing">No reference shot.</p></figure>`;
      const appShot = shot.image
        ? `<figure><figcaption>This app${shot.width === CAPTURE_WIDTH && shot.height === CAPTURE_HEIGHT ? "" : ` (${shot.width}×${shot.height})`}</figcaption><img src="captures/${esc(shot.image)}" alt=""></figure>`
        : `<figure><figcaption>This app</figcaption><p class="missing">${esc(shot.error ?? "Not captured")}</p></figure>`;
      const overlay =
        shot.image && shot.scene.reference
          ? `<div class="overlay"><img src="captures/${esc(shot.image)}" alt=""><img src="${referenceDir}/${esc(shot.scene.reference)}" alt=""></div>`
          : "";
      return `<article id="${esc(shot.scene.id)}"><h2>${esc(shot.scene.title)}</h2><p>${esc(shot.scene.note)}</p><div class="pair">${ref}${appShot}</div>${overlay}</article>`;
    })
    .join("\n");
  const list = shots
    .map((shot) => {
      const state = shot.error ? "failed" : "captured";
      const ref = shot.scene.reference ?? "no reference shot";
      return `<li><a href="#${esc(shot.scene.id)}">${esc(shot.scene.title)}</a> <span class="${state}">${state}</span> <span class="ref">${esc(ref)}</span></li>`;
    })
    .join("\n");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Visual review</title>
<style>
  body { margin: 0; font: 15px/1.4 system-ui, sans-serif; background: #111; color: #f5f5f5; }
  header, article { padding: 24px; max-width: 2200px; }
  a { color: #9ec1ff; } ol { padding-left: 20px; } li { margin: 4px 0; }
  .failed { color: #ff8d8d; } .captured { color: #9ddeaf; } .ref { color: #aaa; }
  .pair { display: flex; gap: 16px; align-items: flex-start; flex-wrap: wrap; }
  figure { margin: 0; } figcaption { margin-bottom: 6px; color: #aaa; }
  img { width: 520px; height: auto; background: #000; }
  .missing { width: 520px; min-height: 80px; margin: 0; padding: 12px; background: #2a2a2a; }
  .overlay { position: relative; width: 520px; margin-top: 12px; }
  .overlay img { position: absolute; inset: 0; width: 100%; }
  .overlay img:last-child { opacity: 0.45; }
  .overlay { height: 380px; }
</style></head><body>
<header><h1>Visual review</h1><p>Core screens at ${CAPTURE_WIDTH}×${CAPTURE_HEIGHT}, beside the reference. The overlay lays the reference on the capture.</p><ol>${list}</ol></header>
${cards}
</body></html>`;
}

async function main(): Promise<number> {
  nativeTheme.themeSource = theme;
  Menu.setApplicationMenu(null);
  registerFixtures();
  const win = new BrowserWindow({
    width: CAPTURE_WIDTH,
    height: CAPTURE_HEIGHT,
    useContentSize: true,
    show: false,
    backgroundColor: windowBackground(theme === "dark"),
    autoHideMenuBar: true,
    // The app window's own frame, so macOS's screenshots show the page as it really is there (#117).
    ...frameOptions(platformFor()),
    // CI's macOS screen is 1024×768: without this, macOS shrinks the window to fit and every capture is too small.
    enableLargerThanScreen: true,
    webPreferences: { preload: preloadFile, sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  win.once("ready-to-show", () => win.showInactive());

  mkdirSync(captureDir, { recursive: true });
  const shots: Shot[] = [];
  for (const current of SCENES) {
    try {
      const captured = await captureScene(win, current);
      const want = current.size ?? { width: CAPTURE_WIDTH, height: CAPTURE_HEIGHT };
      const sizeOk = captured.width === want.width && captured.height === want.height;
      shots.push({
        scene: current,
        image: captured.file,
        width: captured.width,
        height: captured.height,
        error: sizeOk ? null : `Captured ${captured.width}×${captured.height}, expected ${want.width}×${want.height}`,
      });
      console.log(`review: ${current.id} ${captured.width}×${captured.height}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      shots.push({ scene: current, image: null, width: 0, height: 0, error: message });
      console.error(`review: ${current.id} failed: ${message}`);
    }
  }
  writeFileSync(join(outDir, "index.html"), report(shots));
  console.log(`review: wrote ${join(outDir, "index.html")}`);
  const failed = shots.filter((shot) => shot.error).length;
  return failed === 0 ? 0 : 1;
}

app.whenReady().then(
  () =>
    main().then(
      (code) => app.exit(code),
      (err: unknown) => {
        console.error(err);
        app.exit(1);
      },
    ),
  (err: unknown) => {
    console.error(err);
    app.exit(1);
  },
);
