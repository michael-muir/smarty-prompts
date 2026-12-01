# #157 7-1 Workspaces and shared packages (contracts, client, ui)

Issue: #157 · Milestone: Phase 7 · Every device, any backend · Requirements: P-PLAT-1, NFR-UX-1

## Goal

Split the code a web and a mobile shell will share out of the desktop app and the gateway, into npm workspace
packages, without changing what anything does.

## Scope

- In:
  - npm workspaces at the root: `packages/*`.
  - `packages/contracts`: the shared types. For now `src/index.ts` re-exports `server/src/types.ts`; the file
    itself moves in a later, coordinated step (other Phase 7 work edits it in parallel).
  - `packages/client`: the typed gateway client, moved from `server/src/client/` (gateway client, SSE subscribe
    with resume, transcript view).
  - `packages/ui`: the React screens and components, moved from `app/src/renderer/src/`, with the tests that
    only test them (moved from `app/test/`). The desktop app's renderer entry (`app/src/renderer/index.html`)
    loads `packages/ui/src/main.tsx`.
- Out:
  - Moving `server/src/types.ts` into contracts (last Phase 7 step, coordinated).
  - The platform bridge: `packages/ui` still calls `window.desktop` and imports `app/src/shared/` (#158).
  - Other server modules the UI imports (`local/rules.ts`, `model-label.ts`, `routines/schedule.ts`, `runs.ts`,
    `search.ts`, `usage.ts`) stay in `server/src` until contracts owns them.
  - `server/` and `app/` stay separate installs with their own lockfiles: the packaged app stages the gateway
    with `npm ci` from `server/package-lock.json`, and electron-builder packs from `app/node_modules`. Making
    them workspaces too would change packaging and is not needed yet.

## Design

```
packages/
  contracts/  @smarty-prompts/contracts  src/index.ts (re-export of server/src/types.ts)
  client/     @smarty-prompts/client     src/gateway-client.ts, subscribe.ts, transcript-view.ts
  ui/         @smarty-prompts/ui         src/** (was app/src/renderer/src), test/**
```

- Imports stay relative paths with `.ts` extensions, as today across `app/` and `server/`; no build step and no
  path aliases. Client and UI code import shared types from `packages/contracts/src/index.ts`.
- The UI's runtime dependencies (React, react-markdown, remark-gfm, TanStack Virtual, noVNC, Inter) move from
  `app/package.json` to `packages/ui/package.json` at the same exact versions, so they install once at the root
  where the UI files resolve them. Nothing in the app's main process or preload used them; the renderer is
  bundled by Vite, so the packaged app doesn't need them in its `node_modules`. No new dependency.
- `packages/ui` typechecks itself (`tsconfig.json` for the DOM code, `tsconfig.test.json` for its node tests).
- Root scripts: `typecheck` and `test` also run `--workspaces --if-present`. CI and `npm run verify` are
  otherwise unchanged; the root `npm ci` CI already runs now installs the workspaces.
- `app/test/brand.test.ts` also checks the shipped package sources.

## Interfaces

No code interface changes. Moved files keep their exports. New package names: `@smarty-prompts/contracts`,
`@smarty-prompts/client`, `@smarty-prompts/ui` (private, never published).

## Test plan

| Acceptance criterion (from the issue) | Shown by |
| --- | --- |
| npm workspaces | root `package.json` `workspaces`; `npm ci` at the root installs `packages/ui`'s dependencies |
| types in packages/contracts, server/src/types.ts unchanged for its importers | typecheck of server, app and ui |
| server/src/client moved to packages/client | server tests that use the client (`gateway-client`, `sse-resume`, `transcript-view`, `activity`) pass |
| app/src/renderer/src moved to packages/ui | `packages/ui` tests (moved, unchanged apart from paths); `npm run smoke` |
| No behavior change: tests and review captures unchanged | `npm run verify`; `npm run review` captures compared byte for byte with the ones from `main` (manual check, recorded in the PR) |

## Risks and open questions

- Two copies of React would break hooks. Only `packages/ui` depends on React now, so one copy installs, at the
  root.
