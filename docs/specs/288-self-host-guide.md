# #288 Self-hosting guide

Issue: #288 · Milestone: Phase 9 · Requirements: FR-HOST-2 · Design: TRD §8 (9-9) · Builds on: #287

## Goal

A person with a Linux server can install SmartyPrompts, put HTTPS in front, back it up, update it and connect the
browser, desktop and phone apps, by following one page.

## Scope

- In: `docs/self-host.md` (requirements, install, first account, HTTPS with Caddy, connecting apps, update,
  backups and restore); a link from the README; a `create-account <name>` gateway command.
- Out: a pairing-code screen in the UI (the guide makes a code with the launch token for now); Caddy in the
  Compose file (the guide uses Caddy on the host, with a note for a container).

## Design

- The first account: `POST /auth/setup` answers only loopback (#160), and in a container the host's requests
  aren't loopback, so the web setup screen can't be used on a server. `node src/main.ts create-account <name>`
  (password on stdin, like `reset-password`) makes it through `AuthStore.createAccount`, which refuses a second
  account. Run through `docker compose exec`.
- Backups: stop, tar the `smartyprompts_data` volume with a throwaway container, start. Restore unpacks into a
  fresh volume and gives it back to uid 1000 (`node`).

## Interfaces

- `server/src/auth/reset.ts`: `createFirstAccount(store, name, password): Promise<string>`.
- `node src/main.ts create-account <name>` (exit 2 without a name, 1 with a message on failure).

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| docs/self-host.md covers requirements, install, update, HTTPS with Caddy, backups, connecting desktop and mobile | the guide's sections |
| Followed once end to end on a clean Linux VM or container | manual check in the PR (Docker-in-Docker host) |

Other tests: `auth-cli.test.ts` (first account made, weak password refused, second account refused).

## Risks and open questions

- `docker compose pull` for an update can't be tried before the first image is published (#287's release job).
