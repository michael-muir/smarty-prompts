// Browser tests for the web app (issue 175, VR-4): the same flows in Chromium, Firefox and WebKit, each at phone,
// tablet and desktop width, against a gateway with the fake provider.
import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.E2E_PORT ?? 8788);
const SIZES = {
  phone: { width: 390, height: 844 },
  tablet: { width: 820, height: 1180 },
  desktop: { width: 1280, height: 800 },
} as const;
const ENGINES = {
  chromium: devices["Desktop Chrome"],
  firefox: devices["Desktop Firefox"],
  webkit: devices["Desktop Safari"],
} as const;

export default defineConfig({
  testDir: "e2e",
  globalSetup: "./e2e/setup.ts",
  // One gateway, one account: the flows share it, so they run one at a time.
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: { baseURL: `http://127.0.0.1:${PORT}`, trace: "retain-on-failure" },
  projects: Object.entries(ENGINES).flatMap(([engine, device]) =>
    Object.entries(SIZES).map(([size, viewport]) => ({
      name: `${engine}-${size}`,
      use: { ...device, viewport },
    })),
  ),
  webServer: {
    command: "node e2e/serve.ts",
    url: `http://127.0.0.1:${PORT}/manifest.webmanifest`,
    env: { E2E_PORT: String(PORT) },
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
