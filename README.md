<img src="assets/icon.svg" width="64" height="64" alt="">

# SmartyPrompts

[![Windows and Linux](https://github.com/michael-muir/smarty-prompts/actions/workflows/verify.yml/badge.svg)](https://github.com/michael-muir/smarty-prompts/actions/workflows/verify.yml)
[![macOS](https://github.com/michael-muir/smarty-prompts/actions/workflows/verify-macos.yml/badge.svg)](https://github.com/michael-muir/smarty-prompts/actions/workflows/verify-macos.yml)

A desktop agent app, its interface modeled on Grok Bot's, where each bot can run on a different model
backend: Claude, OpenAI-compatible APIs (OpenAI, xAI, OpenRouter), local models (Ollama, LM Studio) or Gemini.

![SmartyPrompts with five bots in the sidebar: Nova's chat plans a trip to Lisbon, with its steps, a day-by-day table and a packing list from another bot, and Nova's panel shows it runs on Claude.](assets/screenshot.png)

## Repository layout

| Path | Contents |
|---|---|
| `design/source/` | The pipeline that generated the original design screens (`screens.html` → `run.mjs` → `dom2svg.js` → SVG) |
| `design/previews/` | PNG previews of every design screen |
| `reference/BEHAVIOR.md` | Teardown of how Grok Bot works: processes, sign-in, cloud box, conversation loop, remote-control bridge, feature map |
| `reference/screens/`, `reference/dom/` | Screenshots and computed-style captures of the real app, used as the visual reference |
| `reference/raw/` | Decoded protobuf message schemas and the list of renderer-to-main RPC methods |
| `server/` | Agent gateway: HTTP/SSE API, transcript store, approvals, and provider adapters (Claude, plus a fake for tests) |
| `docs/FUTURE_FEATURES.md` | Features deferred for later: routines, connectors, vault, voice, multiple bots and group chats |

## Status

- [x] UI/UX reverse-engineered and designed
- [x] Behavior teardown
- [x] Backend: agent gateway with a provider interface and the Claude adapter ([`server/`](server/README.md))
- [ ] Backend: Codex and Cursor adapters
- [ ] Bot's computer in a container (WSL or Docker, plus noVNC live view)
- [ ] Desktop client wired to the backend
- [ ] [Future features](docs/FUTURE_FEATURES.md)

## Run it on a server

One command installs the gateway and web app with Docker Compose; the desktop app and phones connect to it. See
[`docs/self-host.md`](docs/self-host.md).

## Notes

Reference material was captured from a locally installed copy of Grok Bot for design reference only.
This project does not use Grok Bot's or Cursor's private APIs, and anything shipped should use its own
name, mascot and copy.

## Development

```bash
npm install && npm --prefix server install && npm --prefix app install
npm run verify   # lint, format check, typecheck, tests
npm run smoke    # build the app, open it, list the bots, exit 0 on success
npm run review   # capture the core screens and write review/out/index.html
```

Every pull request runs `npm run verify` and that smoke launch on Windows and Linux. macOS runs every Monday,
from the Actions "Run workflow" button, and when a pull request changes the workflows or `app/src/main/platform/`.

Work follows the [software factory process](docs/factory/PROCESS.md), and the coding standards are in
[`CLAUDE.md`](CLAUDE.md).
