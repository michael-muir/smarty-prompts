# #159 7-3 API v1, standalone gateway, container image

Issue: #159 · Milestone: Phase 7 · Every device, any backend · Requirements: FR-GW-1, FR-GW-3 · Design: TRD §2.2

## Goal

The gateway runs on its own (a server, a container) with a versioned API, and can serve the web app from `/`.

## Scope

- In:
  - Every route also answers under `/api/v1/…` with the same shape. Today's paths stay as aliases, so the
    desktop app and clients change nothing yet.
  - `node server/src/main.ts` standalone, configured by documented environment variables, including a new
    `GATEWAY_HOST`. Binding anywhere but loopback needs `GATEWAY_TOKEN`; without one the gateway refuses to start.
  - A container image for the gateway: `server/Dockerfile` (not the bot computer image in `container/`).
  - Static files from `WEB_DIR` at `/` when set: `GET`/`HEAD` of `/` (its `index.html`) and of paths whose last
    segment has a dot (files like `/assets/app.js`), only when the file exists inside `WEB_DIR`. No web build
    exists yet; tests use a placeholder folder.
- Out:
  - Moving clients to `/api/v1` (with the web shell), accounts, pairing, TLS, background mode (later Phase 7
    issues). Same-origin browser calls from a non-loopback web page still need `GATEWAY_ALLOWED_ORIGINS` until
    accounts land.
  - Webhook listener paths (they have their own port).

## Design

- `http.ts`: one pure `apiPath(pathname)` strips a leading `/api/v1` (`/api/v1` alone becomes `/`). The request
  handler routes on the result, so both forms reach the same code.
- Static files come before the token check: a browser loads the page before it has a token. They are served only
  for the paths above, never for anything under `/api/`, never outside `WEB_DIR` (resolved and checked), with
  `Content-Security-Policy: default-src 'self'` and `X-Content-Type-Options: nosniff`. Anything else falls through
  to the API as today, so `/` without `WEB_DIR` is the API's 404.
- `main.ts`: `GATEWAY_HOST` (default `127.0.0.1`), `WEB_DIR`. A pure `checkBind(host, token)` returns an error
  message for a non-loopback host without a token.
- `server/Dockerfile`: `node:24.11.1-bookworm-slim` (exact tag), `npm ci --omit=dev`, `DATA_DIR=/data` (a volume),
  `GATEWAY_HOST=0.0.0.0`, `BOT_COMPUTER=folder`, `SECRET_STORE=file`, port 8787, runs as `node`. The token is
  given at `docker run`. No new npm dependency.

## Interfaces

- `HttpDeps.webDir?: string`.
- Env: `PORT`, `GATEWAY_HOST`, `GATEWAY_TOKEN`, `GATEWAY_ALLOWED_ORIGINS`, `DATA_DIR`, `WEB_DIR`, `BOT_COMPUTER`,
  `SECRET_STORE` (documented in `server/README.md`).

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Routes under /api/v1, old shapes kept | `server/test/api-v1.test.ts`: `/api/v1/health`, `/api/v1/bots` equal `/health`, `/bots`; token still required under `/api/v1` |
| Runs standalone | `checkBind` tests (loopback fine, `0.0.0.0` needs a token); manual: `node server/src/main.ts` with env vars |
| Container image | `server/Dockerfile`; manual: `podman build` and a `/api/v1/health` call against the running image |
| Serves the web build at / | `api-v1.test.ts` with a placeholder `WEB_DIR`: `/` gives its `index.html` without a token, files by path, `..` and `/api/` never served, no `WEB_DIR` gives 404 |

## Risks and open questions

- Static files skip the token by design; the folder must hold only the public web build.
