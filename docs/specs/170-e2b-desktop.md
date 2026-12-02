# #170 (part 3) A desktop and live view on E2B

Issue: #170 · Milestone: Phase 7 · Every device, any backend · Requirements: P-BOX-2, FR-SB-3, FR-SB-5, NFR-SEC-5 ·
Design: TRD §2.6

## Goal

A bot whose computer is an E2B sandbox gets the same desktop as a Docker bot. That means its screen and browser
tools in runs, and the person's live view and Take control through our screen gateway. Docker or Podman stays the
default.

## Owner decisions (2026-12-01)

- Start with one vendor, E2B. Boat and Daytona have no desktop for now.
- Live view is option (a): the screen gateway proxies to E2B's token-protected per-port host. The token never
  reaches the model, the transcript or the logs. This is a documented exception to NFR-SEC-5, for cloud desktops
  only (recorded in `docs/SRD.md`).
- No account actions by agents. The owner builds the template with their own key.

## Scope

- In:
  - **Template.** `container/e2b/`: a template definition made from the shared desktop image (`container/box`),
    and a build script the owner runs (`E2B_API_KEY=… npm --prefix container/e2b run build`). It pins the `e2b` SDK
    at 2.64.0; that SDK is the reason for this folder's one dependency. Nothing in the gateway depends on it.
  - **Desktop and page browser on the E2B provider**, through the shared desktop over `exec` (#167, #169).
  - **Live view through the screen gateway**, via E2B's preview host.
  - **Emulator support** for the preview host in `server/test/emulators/e2b`.
  - **A live check** that reports "not run" without `E2B_API_KEY` and `E2B_TEMPLATE`.
- Out:
  - Desktops on Boat and Daytona.
  - Settings UI. The template name comes from `E2B_TEMPLATE` in `server/.env`.

## Design

**Sandboxes are private.** E2B sandboxes are created with `network: {allowPublicTraffic: false,
exposeLocalhostPorts: false}`.

- With `allowPublicTraffic: false`, every port URL needs the sandbox's traffic token. It goes in the header
  `e2b-traffic-access-token`, as the docs' secured-access pages describe.
- With `exposeLocalhostPorts: false`, services that listen only on loopback stay inside the sandbox: VNC on 5900 and
  DevTools on 9222.
- Only websockify on 6080 can be reached, and only with the token.

The create and connect answers carry `trafficAccessToken` and `domain` (the `Sandbox` schema in E2B's public
OpenAPI). The backend keeps them in memory per sandbox, like the envd token.

**Template.** E2B builds templates from a single-stage Dockerfile (`Template().fromDockerfile`). The build script
reads `container/box/Dockerfile` and adapts it with a pure function (tested):

- `COPY`'d files are inlined as base64 `RUN` lines, so no build context is needed.
- `CMD` and `EXPOSE` are dropped. A start command would run at build time and be snapshotted, and the desktop needs
  a per-sandbox password.
- `HOME` and `WORKDIR` become `/home/user`, the E2B user's home.

The owner runs the script with their own key and puts the template name in `E2B_TEMPLATE`. Without a template, E2B
bots use `base`. There, the desktop fails plainly: "This E2B sandbox has no desktop. Build the desktop template
(container/e2b) and set E2B_TEMPLATE."

**Starting the desktop.** `RemoteSandboxProvider.desktop.liveSession(h)` runs only for a backend that offers
`preview` (E2B):

1. It checks whether websockify answers on 6080 inside the sandbox.
2. If not, it starts `box-desktop` detached, with a fresh random `VNC_PASSWORD`. The password goes in the command's
   environment, never on its command line.
3. It waits up to 20 s for 6080.

The password is kept in the gateway's memory per bot. A gateway restart, or a desktop the gateway didn't start,
means a restart with a new password. The session returns `{url, headers, password}`. The url is
`https://6080-<sandboxID>.<domain or e2b.app>` and the headers hold the traffic token.

**Shared desktop and browser in runs.** `RemoteSandboxProvider` gets `pageBrowser` (the same `ExecPageBrowser`) when
its backend has a desktop. Run places (#170 part 2) also carry `computer`, from main.ts: `SharedDesktop` and the page
browser, each call starting the desktop first. Take control pauses the bot as on Docker.

**Screen gateway.** `desktopOf` now returns a `DesktopEndpoint`:

```ts
export type DesktopEndpoint =
  | { port: number; password: string }
  | { url: string; headers: Readonly<Record<string, string>>; password: string };
```

For a `url`, the gateway opens TLS to the host (plain TCP for an `http:` url, which only the emulator uses). It
sends the same upgrade request, with `Host` set to that host and the given headers added, then pipes and filters as
before.

The headers are only ever written to that socket. Errors and logs name the bot, never the url's headers. Viewers
still need the capability, as before. The token never leaves the gateway.

main.ts sends a screen request for an E2B bot to its provider, and for a container bot to the container.

**Emulator.** The emulator does three things for the desktop:

- It answers create and connect with `trafficAccessToken` and `domain`.
- It treats the desktop start line (it contains `box-desktop`) and the 6080 probe as built-ins. It records that the
  password came in the environment.
- It serves the preview host at `/preview/<port>-<sandboxID>`: an upgrade with the right token gets 101 and an echo,
  and without the token it gets 403. The backend's preview url is injectable for this.

## Test plan

| Check | Shown by |
| --- | --- |
| Sandboxes are created private, token and domain kept | `sandbox-e2b.test.ts`: create body has `network`, emulator drift fixture has `trafficAccessToken` |
| Desktop starts once, password only in env | `sandbox-e2b-desktop.test.ts`: liveSession twice starts once; emulator saw `VNC_PASSWORD` in envs, not in the line |
| Live view through the preview host with the token | `sandbox-e2b-desktop.test.ts`: a control socket via `ScreenGateway` echoes; the emulator refuses an upgrade without the token |
| Token never in logs or errors | same test: captured console output and the error from a refused upgrade don't contain the token |
| Template Dockerfile adaptation | `e2b-template.test.ts`: COPY inlined, CMD/EXPOSE dropped, HOME `/home/user` |
| Live (opt-in) | `live/sandbox-cloud.live.ts`: E2B desktop screenshot with `E2B_API_KEY` and `E2B_TEMPLATE`, "not run" without |

## Risks and open questions

- E2B's docs don't say whether the traffic token works for WebSocket upgrades. The live check will show it.
- `exposeLocalhostPorts: false` needs a template with a recent envd. A fresh build has one.
- The fixture fields are transcribed from E2B's OpenAPI (checked 2026-12-01), not captured live.
