// The phone app's entry (issue 176): paired, the app on the mobile Platform; otherwise the pairing screen.
// smartyprompts:// links pair (from a QR code opened by the camera app) or bring a chat's bot forward.
import { SecureStorage } from "@aparajita/capacitor-secure-storage";
import { App } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import { BarcodeFormat, BarcodeScanner } from "@capacitor-mlkit/barcode-scanning";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { startUi } from "../../packages/ui/src/main.tsx";
import "../../packages/ui/src/styles.css";
import "../../packages/ui/src/onboarding/onboarding.css";
import { forgetPaired, loadPaired, redeem, type SecureStore, savePaired } from "./device.ts";
import { parseDeepLink } from "./links.ts";
import { mobilePlatform } from "./mobile-platform.ts";
import { Pair } from "./Pair.tsx";

const VERSION = import.meta.env.VITE_APP_VERSION ?? "";

const secure: SecureStore = {
  get: async (key) => {
    const v = await SecureStorage.get(key);
    return typeof v === "string" ? v : null;
  },
  set: (key, value) => SecureStorage.set(key, value),
  remove: async (key) => {
    await SecureStorage.remove(key);
  },
};

function platformName(): "ios" | "android" | "other" {
  const p = Capacitor.getPlatform();
  return p === "ios" || p === "android" ? p : "other";
}

async function scan(): Promise<string | undefined> {
  const { supported } = await BarcodeScanner.isSupported();
  if (!supported) return undefined;
  const { camera } = await BarcodeScanner.requestPermissions();
  if (camera !== "granted" && camera !== "limited") throw new Error("SmartyPrompts may not use the camera.");
  const { barcodes } = await BarcodeScanner.scan({ formats: [BarcodeFormat.QrCode] });
  return barcodes[0]?.rawValue;
}

function storage() {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

async function pairWith(gateway: string, code: string) {
  const paired = await redeem(gateway, code, `${platformName() === "ios" ? "iPhone" : "Phone"}`, platformName());
  await savePaired(secure, paired);
  location.reload();
}

async function start() {
  // A pairing link while not yet paired (the camera app opened the QR code) pairs at once.
  App.addListener("appUrlOpen", ({ url }) => {
    const link = parseDeepLink(url);
    if (link?.kind === "pair") void pairWith(link.gateway, link.code).catch((err) => console.warn(err));
  }).catch((err: unknown) => console.warn("Links won't open the app", err));

  const paired = await loadPaired(secure);
  if (paired) {
    startUi(
      mobilePlatform({
        paired,
        version: VERSION,
        storage: storage(),
        ...(Capacitor.getPlatform() === "android" ? { scanCode: scan } : {}),
        // This phone was removed from the gateway: pair again.
        onSignedOut: () => void forgetPaired(secure).finally(() => location.reload()),
      }),
    );
    return;
  }
  const root = document.getElementById("root");
  if (!root) throw new Error("index.html has no #root element");
  createRoot(root).render(
    <StrictMode>
      <Pair scan={Capacitor.getPlatform() === "android" ? scan : undefined} onPair={pairWith} />
    </StrictMode>,
  );
}

void start();
