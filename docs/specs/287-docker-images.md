# #287 Published Docker images, Compose file and installer

Issue: #287 · Milestone: Phase 9 · Requirements: FR-HOST-1 · Design: TRD §8 (9-8)

## Goal

Run SmartyPrompts (gateway and web app) on a server without a checkout: pull a published image, or run one
script that sets up Docker Compose with random secrets.

## Scope

- In: a multi-stage `server/Dockerfile` (gateway + built web client, non-root, `/data` volume); a GHCR publish job
  in `release.yml` for linux/amd64 and linux/arm64; `infra/compose/compose.yaml`; `infra/compose/install.sh`;
  a pull-request workflow that builds the image on both architectures, installs through `install.sh`, starts it
  with Compose and checks `/api/v1/health`; ShellCheck for `install.sh`.
- Out: the self-hosting guide, HTTPS and backups (#288); the bot computer image in `container/` (unchanged).

## Design

- **Image** (`server/Dockerfile`, built from the repository root so the web client and `packages/` are in the
  context). Stage `web` installs only the web, ui, client and contracts workspaces (not the mobile app's Capacitor
  packages) and runs `npm run web`. Stage `deps` runs `npm ci --omit=dev` for the gateway. The final stage is
  `node:24.11.1-bookworm-slim` with `node_modules`, `server/src` and the web build in `/app/web`
  (`WEB_DIR=/app/web`), `DATA_DIR=/data` as a volume, `USER node`, `GATEWAY_HOST=0.0.0.0`, file secret store and
  folder computers as before (#159). The gateway still refuses to bind to 0.0.0.0 without `GATEWAY_TOKEN` or an
  account. A root `.dockerignore` keeps `node_modules`, builds, `.env` files, docs and reference material out.
- **Publish** (`release.yml`, job `image`): on a `v*` tag only. Buildx with QEMU builds both platforms and pushes
  `ghcr.io/michael-muir/smarty-prompts:<version>` and, for a release that isn't a pre-release, `:latest`
  (`docker/metadata-action` semver + `latest=auto`). The job alone has `packages: write`.
- **Compose** (`infra/compose/compose.yaml`): one `gateway` service from the image (`SMARTY_VERSION`, default
  `latest`), `.env` as its environment, a named `data` volume, port 8787 on 127.0.0.1 by default (`SMARTY_BIND`,
  `SMARTY_PORT` change it), and a health check that calls `/api/v1/health` with the token.
- **Installer** (`infra/compose/install.sh`, POSIX sh): makes `SMARTY_DIR` (default `./smartyprompts`), keeps an
  existing `compose.yaml` or downloads it from `main` (`SMARTY_COMPOSE_FILE` copies a local one), writes `.env`
  only if there is none: `GATEWAY_TOKEN` from 32 bytes of `/dev/urandom`, mode 600, written to a temp name and
  moved into place. Then `docker compose up -d` (which pulls a missing image), unless `SMARTY_NO_START=1`.
- **CI** (`.github/workflows/gateway-image.yml`): on pull requests touching the image's inputs, weekly and by
  hand. ShellCheck job; image job on `ubuntu-latest` and `ubuntu-24.04-arm` that builds (never pushes), runs
  `install.sh` twice (token format, mode 600, second run leaves `.env` unchanged), `docker compose up --wait`
  (the health check passes), then `/api/v1/health` with the token, 401 without it, the web app at `/`, non-root
  user, and the machine architecture.

## Interfaces

- Image: `ghcr.io/michael-muir/smarty-prompts:<version>|latest`, port 8787, volume `/data`, env as the gateway.
- `install.sh` settings: `SMARTY_DIR`, `SMARTY_VERSION`, `SMARTY_NO_START`, `SMARTY_COMPOSE_FILE`.
- Compose settings (in `.env`): `GATEWAY_TOKEN`, `SMARTY_VERSION`, `SMARTY_BIND`, `SMARTY_PORT`,
  `GATEWAY_PUBLIC_URL`.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Multi-stage image (gateway + web client), non-root, DATA_DIR volume | `gateway-image` job: web app at `/`, `id -u` not 0; Dockerfile `VOLUME /data` |
| release.yml pushes amd64 and arm64 to GHCR with version and latest tags | `image` job in `release.yml` (runs on the next tag; not run in a PR, which never pushes) |
| compose.yaml and install.sh (random secrets, keeps existing .env); ShellCheck in CI | `gateway-image`: ShellCheck job; install twice, token format, mode 600, `.env` unchanged |
| CI starts the image and gets a healthy /api/v1 response | `gateway-image`: `compose up --wait` and `/api/v1/health` on amd64 and arm64 |

Manual check (done): built and started locally with Docker 29 through `install.sh` and Compose; healthy, 401
without the token, uid 1000.

## Risks and open questions

- The publish job is first exercised by a real tag. It needs the repository's GHCR package to allow the
  workflow's `GITHUB_TOKEN` (the default for a package the repository creates). The package starts private; the
  owner makes it public in the package settings once.
- arm64 in `release.yml` is built under QEMU, which is slower than native; the pull-request check builds natively.
