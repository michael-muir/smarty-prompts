// The web app's entry (issue 175): signed in, the app on the web Platform; otherwise the sign-in screen.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { startUi } from "../../packages/ui/src/main.tsx";
import "../../packages/ui/src/styles.css";
import "../../packages/ui/src/onboarding/onboarding.css";
import { SignIn } from "./SignIn.tsx";
import { serviceWorkerUpdates } from "./sw-updates.ts";
import { webPlatform } from "./web-platform.ts";

/** The build's version, for Settings' About. */
const VERSION = import.meta.env.VITE_APP_VERSION ?? "";

function storage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

const toSignIn = () => location.reload();

async function signedIn(): Promise<boolean> {
  const res = await fetch("/api/v1/auth/me", { credentials: "same-origin", headers: { "x-smartyprompts": "1" } });
  return res.ok;
}

async function start(): Promise<void> {
  const updates = serviceWorkerUpdates();
  if (await signedIn().catch(() => false)) {
    startUi(
      webPlatform({
        baseUrl: location.origin,
        version: VERSION,
        storage: storage(),
        ...(updates ? { updates } : {}),
        onSignedOut: toSignIn,
      }),
    );
    return;
  }
  const root = document.getElementById("root");
  if (!root) throw new Error("index.html has no #root element");
  createRoot(root).render(
    <StrictMode>
      <SignIn onSignedIn={() => location.reload()} />
    </StrictMode>,
  );
}

void start();
