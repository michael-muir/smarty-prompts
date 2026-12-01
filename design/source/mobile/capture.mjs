// Captures the proposed phone and narrow-window screens from the running app, with mobile.css laid over it.
//
// Run the app in an isolated profile with fake bots and a debug port (see README.md), then:
//   node design/source/mobile/capture.mjs [port] [only-scene-name]
// Writes reference/screens/mobile/*.png and reference/screens/narrow/*.png.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..", "..");
const port = Number(process.argv[2] ?? 9411);
const only = process.argv[3];
const css = readFileSync(join(here, "mobile.css"), "utf8");
// The file is one function expression (after its comment line); drop the formatter's closing semicolon to call it.
const extras = readFileSync(join(here, "extras.js"), "utf8").trim().replace(/;$/, "");

const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = targets.find((t) => t.type === "page");
// Only ever drive our own app: another app on this port could act on a real computer.
if (!page || page.title !== "SmartyPrompts" || !page.url.includes("/app/out/renderer/index.html")) {
  throw new Error(`Port ${port} isn't SmartyPrompts: ${page?.title} ${page?.url}`);
}
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0;
const pending = new Map();
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id && pending.has(d.id)) {
    pending.get(d.id)(d);
    pending.delete(d.id);
  }
};
const send = (method, params = {}) =>
  new Promise((r) => {
    const i = ++id;
    pending.set(i, r);
    ws.send(JSON.stringify({ id: i, method, params }));
  });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function ev(expr) {
  const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 400));
  return r.result?.result?.value;
}

/** Clicks the visible button whose label, title or text is `label` (the last one, nearest the composer). */
async function click(label) {
  const found = await ev(`(() => {
    const L = ${JSON.stringify(label)};
    const b = [...document.querySelectorAll("button,[role=menuitem],[role=tab],a")]
      .filter((e) => e.getClientRects().length)
      .filter((e) => [e.getAttribute("aria-label"), e.title, e.innerText.trim()].includes(L)).pop();
    if (!b) return false;
    b.click();
    return true;
  })()`);
  if (!found) throw new Error(`No button "${label}"`);
  await wait(700);
}
async function key(k, mods = 0) {
  for (const type of ["keyDown", "keyUp"]) {
    await send("Input.dispatchKeyEvent", {
      type,
      key: k,
      code: k.length === 1 ? `Key${k.toUpperCase()}` : k,
      modifiers: mods,
      windowsVirtualKeyCode: k === "Enter" ? 13 : k === "Escape" ? 27 : k.toUpperCase().charCodeAt(0),
      text: type === "keyDown" && k === "Enter" ? "\r" : undefined,
    });
  }
  await wait(700);
}

/** Sends a message to the open bot, as typing it in the composer would. */
async function say(text) {
  await ev(`document.querySelector(".composer textarea")?.focus(), 1`);
  await send("Input.insertText", { text });
  await key("Enter");
  await wait(2500);
}
/** Shows onboarding from its first step (the next reload, after the capture, puts the app back). */
async function onboarding() {
  await ev("window.desktop.settings.set({ onboarded: false }).then(() => location.reload()).then(() => 1)");
  await wait(2500);
  await ev(`(${extras})(${JSON.stringify(css)})`);
}

async function setSize([w, h]) {
  await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 2, mobile: false });
  await wait(300);
}
/** A fresh view of the current bot with the overlay applied. */
async function reset(size) {
  // An onboarding scene leaves onboarding on; every scene starts from the chat.
  await ev("window.desktop.settings.set({ onboarded: true }).then(() => 1)");
  await send("Page.reload");
  await wait(2500);
  await setSize(size);
  await ev(`(${extras})(${JSON.stringify(css)})`);
  await wait(400);
}

const PHONE = [390, 844];
const TABLET = [820, 1180];
const HALF = [720, 900];
const LAPTOP = [1024, 768];

/** Each scene: where it goes, its size, and the steps after a reset. */
const SCENES = [
  ["mobile/01-chat", PHONE, []],
  ["mobile/02-drawer", PHONE, [() => click("Open menu")]],
  ["mobile/03-bot-panel", PHONE, [() => click("Show bot details")]],
  ["mobile/04-bot-menu", PHONE, [() => click("Open menu"), () => ev("window.__openBotMenu('nova')")]],
  ["mobile/05-new-bot", PHONE, [() => click("Open menu"), () => click("New bot")]],
  ["mobile/06-settings", PHONE, [() => click("Open menu"), () => click("Settings")]],
  ["mobile/07-search", PHONE, [() => key("k", 2)]],
  ["mobile/08-message-actions", PHONE, [() => ev("window.__showMessageActions()")]],
  ["mobile/09-approval-card", PHONE, [() => click("Open menu"), () => click("Atlas"), () => say("/tool")]],
  ["mobile/10-error", PHONE, [() => click("Open menu"), () => click("Pip"), () => say("/fail")]],
  ["mobile/11-welcome", PHONE, [onboarding]],
  ["mobile/12-choose-server", PHONE, [onboarding, () => click("Get started"), () => ev("window.__serverChoice()")]],
  ["mobile/13-computer", PHONE, [() => ev("window.__computerView(false)")]],
  ["mobile/14-computer-in-control", PHONE, [() => ev("window.__computerView(true)")]],
  ["narrow/01-tablet-chat", TABLET, []],
  ["narrow/02-tablet-bot-panel", TABLET, [() => click("Show bot details")]],
  ["narrow/03-half-chat", HALF, []],
  ["narrow/04-half-bot-panel", HALF, [() => click("Show bot details")]],
  ["narrow/05-laptop-bot-panel", LAPTOP, [() => click("Show bot details")]],
  ["narrow/06-tablet-settings", TABLET, [() => click("Settings")]],
  ["narrow/07-tablet-choose-server", TABLET, [onboarding, () => click("Get started"), () => ev("window.__serverChoice()")]],
];

for (const [name, size, steps] of SCENES) {
  if (only && !name.includes(only)) continue;
  await reset(size);
  for (const step of steps) await step();
  // No focus rings from the scripted clicks: a person looking at the screen wouldn't see them.
  await ev("document.activeElement?.blur(), 1");
  await wait(600);
  const shot = await send("Page.captureScreenshot", { format: "png" });
  const file = join(repo, "reference", "screens", `${name}.png`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, Buffer.from(shot.result.data, "base64"));
  console.log(`Wrote ${name}.png`);
}
// Leave the app as it was: onboarded, at its own size.
await ev("window.desktop.settings.set({ onboarded: true }).then(() => location.reload()).then(() => 1)");
await send("Emulation.clearDeviceMetricsOverride");
ws.close();
