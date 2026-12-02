# #175 7-19 Web shell, PWA, Playwright

Issue: #175 · Milestone: Phase 7 · Requirements: P-PLAT-5, FR-MO-4, VR-4 · Design: TRD §2.8, §3 ·
Builds on: #158 (`Platform`), #159 (`WEB_DIR`, `/api/v1`), #160 (accounts, cookie sessions), #174 (responsive UI)

## Goal

The same screens run in a browser, served by the gateway: sign in, use the bots, install it as an app. Real
browsers check it at phone, tablet and desktop widths.

## Scope

- In:
  - `web/`, a new npm workspace: a Vite build of `packages/ui` with a web `Platform`, a sign-in screen, a web app
    manifest and icons, and a service worker for the app shell with an "Update available" prompt.
  - The web `Platform`: its `GatewayPort` runs on `packages/client` in the page, authenticated by the `sp_session`
    cookie (HttpOnly, so script never holds a token), sending `X-SmartyPrompts: 1` on every request; local
    settings (theme and the like) in `localStorage`; no `updates`, `window` or `where` (desktop only).
  - The call map: the name → `GatewayClient` method table moves from `app/src/main/ipc-main.ts` to
    `packages/client/src/calls.ts`, so the desktop's main process and the web shell share it. Calls that need the
    desktop (this computer's helper and rules) stay in main; the web says they aren't available in a browser.
  - Served by the gateway from `WEB_DIR` with its strict CSP (#159): `default-src 'self'`, inline styles for React,
    no inline scripts, no `eval`. The service worker and manifest are same-origin files.
  - `GatewayClient` options gain `credentials: "include" | "same-origin"` and extra `headers` (for the CSRF
    header); bearer tokens stay as they are for the desktop.
  - Playwright flows in Chromium, Firefox and WebKit at 390×844, 820×1180 and 1280×800, against a gateway started
    by the test with the fake provider, a fresh data folder and an account:
    sign in; the bots list; send a message and see the fake bot's reply; open a bot's panel; open Settings;
    approve a `/tool` card; sign out. Phone widths use the drawer.
  - CI: a `web` job runs the build and the three engines on Linux for pull requests that touch `packages/ui`,
    `packages/client`, `web/` or the gateway's HTTP code.
- Out:
  - The account set-up screen in the browser (the first account is made on the gateway's computer: desktop or
    `POST /auth/setup` from loopback) and pairing from the browser (later, with Settings › Account).
  - Push notifications and offline actions (mobile issue; the worker caches the shell only, never API answers).
  - HTTPS itself (reverse proxy or the TLS issue).

## New dependencies (dev only, exact versions)

| Package | Version | Why |
| --- | --- | --- |
| `vite` | 8.3.7 | The web build; the same version the desktop app already uses, so one bundler. |
| `@vitejs/plugin-react` | 6.2.1 | React for the web build; same as the desktop app. |
| `@playwright/test` | 1.65.0 | The only maintained runner that drives Chromium, Firefox and WebKit from one test file (TRD §3, VR-4). Released 2026-11-05. Browsers download in CI (`npx playwright install --with-deps`), not in `npm ci`. |

No runtime dependency: the web build ships only what `packages/ui` already uses.

## Design

- `web/index.html` → `web/src/main.ts`: reads `GET /api/v1/auth/me`; signed in → `startUi(webPlatform())`;
  401 → the sign-in screen (`web/src/SignIn.tsx`, using the onboarding styles), which posts to
  `/api/v1/auth/sign-in` and reloads on success.
- `webPlatform()` (`web/src/web-platform.ts`): `kind: "web"`, `gateway` from `callsFor(client)` plus the client's
  `subscribeTranscript`/`subscribeActivity` streams, `connection()` from `/health`, `version()` from the build,
  `ready()` a no-op, `settings` on `localStorage` (wrapped in try/catch, defaults on failure).
- A 401 from any call (session ended or revoked) sends the page to the sign-in screen.
- Service worker (`web/public/sw.js`, hand-written, no library): precaches the built shell (a list Vite writes at
  build time), serves it cache-first, never caches `/api/`; a new worker waits, and the page shows "Update
  available · Reload" (the same update pill style); Reload tells it to `skipWaiting` and reloads.
- Manifest: name, short name, theme and background colors from the tokens' values, icons from `assets/` (192 and
  512 PNG, maskable), `display: standalone`, `start_url: "/"`.
- Gateway: no change beyond what #159 serves; a test checks the CSP header is on every web file and the built
  `index.html` has no inline script.

## Interfaces

- `packages/client/src/calls.ts`: `callsFor(client): {[K in CallName]?: (...args) => Promise<result>}` and
  `runCall(client, name, args)`.
- `GatewayClientOptions.credentials?`, `GatewayClientOptions.headers?`.
- Root scripts: `npm run web` (build), `npm run web:test` (Playwright).

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Vite web build with the web Platform | `web` build in CI; `web/test/web-platform.test.ts` (node:test: calls reach the client with the header and cookie mode; settings fall back when storage throws) |
| Service worker | `web/test/sw.test.ts` (node:test over the worker's handlers: shell cached, `/api/` never cached, update message) and a Playwright check that it registers and the update prompt appears after a new build |
| CSP | `server/test/api-v1.test.ts` extended: header on web files; Playwright: no CSP violations reported in any engine |
| Playwright flows at three breakpoints in three engines (VR-4) | `web/e2e/*.spec.ts`, 9 projects, in the `web` CI job |
| Desktop unchanged | `npm run review` captures byte-identical; smoke |

## Risks and open questions

- WebKit on Linux CI is the slowest engine; the job gets 25 minutes and retries once on failure, reported as flaky.
- Same-origin only: a web app on another origin isn't supported (and `GATEWAY_ALLOWED_ORIGINS` stays for tools).

## As built

- No new `GatewayClient` options: the web Platform hands the client a `fetch` that adds `X-SmartyPrompts: 1` and
  `credentials: "same-origin"` (`sessionFetch`), which the client already accepts.
- The update prompt reuses the UI's update pill: a waiting service worker is an update "ready", and Restart lets it
  take over and reloads. The first worker taking control never reloads a page in use.
- The service worker is `web/src/sw.ts`, type-stripped into `/sw.js` by a small Vite plugin that fills in the shell's
  file list; its pure parts are tested with node:test.
- The flows share one gateway and account, so they run one at a time (36 runs: 4 flows × 9 projects).
