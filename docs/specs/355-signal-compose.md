# #355 Compose service for the Signal REST server

Issue: #355 · Milestone: Phase 11 · More chat apps · Requirements: FR-MSG2-5 · Design:
[TRD §10](../TRD.md#10-phase-11-design) (11-5)

## Goal

Self-hosters get the signal-cli REST API server the Signal bridge (#354) needs with one command, safely.

## Scope

- In: a `signal-cli` service in `infra/compose/compose.yaml`; a CI check that the file parses with and without the
  profile; the command and its care points in `docs/self-host.md` and `docs/bridges.md`.
- Out (and where it goes instead): the adapter (#354); the full Signal guide with screenshots and limits (#358);
  the desktop app, which has no Compose file (a desktop owner runs the server themselves on `localhost`).

## Design

```yaml
signal-cli:
  image: bbernhard/signal-cli-rest-api:0.102   # exact tag, released 2026-11-21
  profiles: ["signal"]                          # off unless --profile signal
  restart: unless-stopped
  environment: { MODE: json-rpc }               # websocket receive (#354)
  volumes: [signal:/home/.local/share/signal-cli]
```

- **No published port.** The server has no auth; it is reachable only on the Compose network, where the gateway
  finds it as `http://signal-cli:8080`, the adapter's default. The adapter refuses non-local URLs (#354).
- **Named volume** `signal` holds the linked device's keys; the self-host guide says to back it up and keep it
  private like `data`.
- **Pinned tag**, no `latest`: updating is a deliberate edit, as the guide says.
- `docker compose pull`/`up` without the profile leave the service alone; the guide says to add the flag.

**CI** (`gateway-image.yml`, which already runs on `infra/**`): a `Compose file` job runs `docker compose config`
with and without `--profile signal`, checks the service only appears with the profile, and checks with `jq` that it
has no ports, an exact numeric tag and `MODE=json-rpc`.

## Interfaces

Compose service `signal-cli`, profile `signal`, volume `signal` (`smartyprompts_signal`). No code changes.

## Test plan

| Acceptance criterion (from the issue) | Shown by |
| --- | --- |
| `signal-cli` service under a `signal` profile, image pinned, `MODE=json-rpc` | CI "Compose file" job (`jq` check of image tag and MODE; service listed only with the profile) |
| Data in a named volume; no published port | `compose.yaml` review; CI `jq` check that `ports` is empty |
| `docker compose --profile signal up -d` documented | `docs/self-host.md` › Signal, `docs/bridges.md` › Signal |
| CI check that the file parses with and without the profile | CI "Compose file" job |

Manual check (run locally): `docker compose config --services` lists only `gateway`; with `--profile signal` it
also lists `signal-cli`, with no `ports`.

## Risks and open questions

- The image is community software; the pinned tag is the control. A later tag may change the data path; the guide
  tells the owner to update on purpose.
