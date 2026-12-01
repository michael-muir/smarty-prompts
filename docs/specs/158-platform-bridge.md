# #158 7-2 Platform bridge and desktop implementation

Issue: #158 · Milestone: Phase 7 · Every device, any backend · Requirements: P-PLAT-1 · Depends on: #157

## Goal

`packages/ui` stops calling `window.desktop` and stops importing from `app/`. It depends on one `Platform`
interface; the desktop shell implements it from today's preload API. A web or mobile shell then only has to
provide its own `Platform`.

## Scope

- In:
  - `packages/contracts/src/platform.ts`: `Platform` and its parts.
  - `packages/contracts/src/gateway-calls.ts`: the call map (`Calls`, `CallName`, `CallResult`), `StreamEvent`,
    `ConnectionInfo` and `isLocalCard`, moved out of `app/src/shared/ipc.ts` (which re-exports them, so main and
    preload are unchanged).
  - `app/src/shared/settings.ts` and `updates.ts` move to `packages/contracts/src/` (pure; the UI and main both
    use them).
  - `packages/ui`: `startUi(platform)` in `main.tsx`; `platform()` in `platform.ts`; every `window.desktop` use
    goes through it. `env.d.ts` (the `window.desktop` global) moves to `app/src/renderer/`.
  - `app/src/renderer/desktop-platform.ts`: `desktopPlatform(window.desktop)`; `app/src/renderer/main.ts` calls
    `startUi` with it.
- Out:
  - The TRD sketch's `openExternal`, `notify`, `pickFiles`, `share`, `scanCode`: nothing in the UI uses them
    today. Each arrives with the feature that needs it.
  - Web and mobile implementations (their own issues).

## Design

The TRD sketches `gateway(): GatewayClient`. On the desktop the renderer never holds the gateway's address or
token: the main process does, and the renderer reaches it through named IPC calls that map one to one onto
`GatewayClient` methods. So the UI's gateway is a `GatewayPort` of named calls and streams, the exact shape the
UI already uses. A web shell implements it over a `GatewayClient` in the page (call name → method), a mobile shell
the same; the desktop forwards to IPC. This keeps the change mechanical and the token out of the renderer.

```ts
interface Platform {
  readonly kind: "desktop" | "web" | "mobile";
  readonly gateway: GatewayPort;          // call(name, ...args), connection, subscribe, subscribeRoom, activity
  version(): Promise<string>;
  ready(botCount: number): void;
  readonly settings: LocalSettingsStore;  // get, set, onChange, onOpen
  readonly updates?: UpdateControls;      // desktop only: get, check, install, onStatus
  readonly window?: WindowControls;       // desktop only: onFullScreen
}
```

Where the desktop-only parts are missing, the UI skips them: no update status is read, and an install reports
that nothing was started. On the desktop they are always there, so nothing changes.

`platform()` throws if a shell renders the UI without calling `startUi` first: a programming error, caught at
once.

## Interfaces

As above, in `packages/contracts/src/platform.ts`. `startUi(platform: Platform): void` from
`packages/ui/src/main.tsx`. `desktopPlatform(api: DesktopApi): Platform` from `app/src/renderer/desktop-platform.ts`.

## Test plan

| Acceptance criterion (from the issue) | Shown by |
| --- | --- |
| packages/ui depends only on the Platform interface | `packages/ui/test/platform-boundary.test.ts`: no `window.desktop` and no import from `app/` in the shared packages; `packages/ui` typechecks without the `window.desktop` global |
| The desktop shell implements it from today's IPC | `app/test/desktop-platform.test.ts`: every member forwards to the preload API with its arguments and results |
| No behavior change | `npm run verify`; `npm run smoke`; `npm run review` captures byte-identical to `main` (manual check in the PR) |

## Risks and open questions

- The `GatewayPort` shape differs from the TRD sketch (see Design). Flagged for the owner in the PR.
