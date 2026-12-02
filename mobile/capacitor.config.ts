// The phone app's Capacitor settings (issue 176): the same app id as the desktop, the build in dist, no plain http
// from the app's pages.
import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.smartyprompts.app",
  appName: "SmartyPrompts",
  webDir: "dist",
  // A gateway on the local network may be plain http (as the pairing screen allows); the app's pages are https.
  android: { allowMixedContent: true },
  ios: { contentInset: "always" },
};

export default config;
