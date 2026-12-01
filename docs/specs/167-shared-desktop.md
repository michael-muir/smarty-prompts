# #167 Shared desktop, screen gateway, Take control (server side)

Issue: #167 · Milestone: Phase 7 · Every device, any backend · Requirements: FR-SB-5, NFR-SEC-5, FR-SB-2 (desktop) ·
Design: TRD §2.6

## Goal

Every sandbox's screen goes through one place in the gateway:

- A bot sees its screen and acts on it with shared code, whatever provider runs it.
- People watch or control the screen through one token-protected WebSocket.
- Taking control stops the bot's screen actions until the person hands back.

## Scope

- In:
  - `server/src/sandbox/desktop.ts`: observe (screenshot) and act (click, type, key, scroll, drag) over
    `SandboxProvider.exec`, and the bot's control lease.
  - `server/src/sandbox/screen.ts`: capabilities and the WebSocket proxy.
  - The HTTP routes.
  - `server/src/tools/screen.ts`: screen tools as a new, additive module.
  - `xdotool` and ImageMagick in the shared image.
- Out:
  - The app's live view moving to the gateway: UI, later. The old `/bots/:id/computer` desktop URL stays until then.
  - Image tool results: screenshots are saved to the workspace and the tool returns their path. Sending them to the
    model as images comes with the tool layer (FR-SB-1).
  - Registering the screen tools in the run's tool list: that's the tool layer's owner; the module exports them.

## Design

**Desktop (shared code).** Each action is one `exec` in the sandbox:

| Action | Command |
| --- | --- |
| Screenshot | `import -window root png:-` |
| Click and move | `xdotool mousemove`, then `click` |
| Typing | `xdotool type --` |
| Keys | `xdotool key` |
| Scroll | buttons 4–7 |
| Drag | `mousedown`, `mousemove`, `mouseup` |

`DISPLAY=:1`. Arguments are validated (integers within the screen, a key name pattern) and passed as argv, never
through a shell.

**Control lease.** One per bot:

- `takeControl(bot)` gives control to the person. From then on every bot action is refused with "The user has
  control of the screen", until `handBack(bot)`.
- Hand back also revokes the person's control capabilities and closes their control sockets.

**Capabilities.**

- `POST /api/v1/bots/:id/screen/view` → `{ url, password, expiresAt }`, where `url` is
  `ws://<gateway>/api/v1/bots/:id/screen?cap=<token>`.
- `POST /api/v1/bots/:id/screen/control` takes control and returns a control capability. A socket opened with it
  may send input.
- `POST /api/v1/bots/:id/screen/handback` hands back.

These routes go through the normal gateway token check.

A capability is 32 random bytes (base64url), stored only as its SHA-256. It expires after 60 s if unused, can be
used once, and is revoked by hand back or by the bot's removal.

**WebSocket proxy.** The gateway's `upgrade` handler accepts only `/api/v1/bots/:id/screen` with a valid capability
for that bot. It also refuses browser origins other than its own, the same rule as HTTP. Then:

1. It wakes the computer through `provider.desktop.liveSession`.
2. It opens a TCP connection to the desktop's WebSocket port on 127.0.0.1.
3. It forwards the upgrade request and pipes bytes both ways.

With a **view** capability, the client-to-server stream is parsed:

- WebSocket frames are unmasked and read.
- The RFB handshake is followed.
- Key, pointer and clipboard messages are dropped. Everything else passes, re-framed.

A malformed stream closes the socket.

**NFR-SEC-5.** Desktop and DevTools ports are published on 127.0.0.1 only (already true for Docker). The gateway is
the only way in from other devices, and only with a capability.

## Interfaces

```ts
// sandbox/desktop.ts
type ScreenAction =
  | { kind: "click"; x: number; y: number; button?: "left" | "right" | "middle"; double?: boolean }
  | { kind: "move"; x: number; y: number }
  | { kind: "type"; text: string }
  | { kind: "key"; keys: string }
  | { kind: "scroll"; x: number; y: number; dx: number; dy: number }
  | { kind: "drag"; from: [number, number]; to: [number, number] };
class SharedDesktop {
  constructor(provider: SandboxProvider, lease: ControlLeases);
  screenshot(h, signal): Promise<Uint8Array>;   // PNG
  act(h, actions: ScreenAction[], signal): Promise<void>;
}
class ControlLeases {
  takeControl(botId); handBack(botId); userHasControl(botId): boolean;
  onHandBack(listener): () => void;
}
// sandbox/screen.ts
class ScreenGateway {
  grant(botId, kind: "view" | "control"): { token: string; expiresAt: number };
  take(botId, token): "view" | "control" | undefined;   // single use
  revoke(botId, kind?): void;
  handleUpgrade(req, socket, head): void;
}
```

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| One token-protected screen gateway | `screen.test.ts`: an upgrade without, with a wrong, an expired or a reused capability is refused; with a good one, bytes reach a fake desktop and come back |
| View and control are separate | `screen.test.ts`: through a view socket, key and pointer messages don't reach the desktop and other messages do; through control, all do |
| Take control pauses the bot until Hand back | `desktop.test.ts`: actions refused while the person has control, allowed after; hand back closes control sockets |
| Shared desktop over exec | `desktop.test.ts`: actions become the expected argv, bad arguments are refused, screenshot returns the PNG bytes |
| NFR-SEC-5 | the existing container test that the port is published on 127.0.0.1 only; a capability is required for the gateway path |

## Risks and open questions

- The view filter relies on parsing RFB from the client. Any client message it doesn't know closes the socket,
  which fails safe.
