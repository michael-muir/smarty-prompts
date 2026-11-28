# #107 Bot desktop: the live view in the bot panel

Issue: #107 (part B of #28) · Milestone: Phase 4 · Bot's computer · Requirements: BX-3 · Story: US-18

## Goal

The user can see a bot's computer live and take it over, as in the reference:

- **The card:** the bot panel's "Computer › Bot's computer" card (reference/screens/43-bot-computer-docked.png).
- **The full view:** a full-window view with "Watching / Take control" (42-bot-computer.png).

The desktop comes from #106.

## Design

### The card (`BotPanel.tsx`)

When the panel opens, it reads `GET /bots/:id/computer` (#106).

- **A plain folder:** the card stays as it is ("Local folder"), not a button.
- **A container:** the card becomes a button, "Bot's computer", with its state: "Not started", "Asleep" or "Awake".
  Pressing it (click, Enter or Space) opens the full view.

### The full view (`app/src/renderer/src/computer/ComputerView.tsx`)

It's a dialog over the whole window, in a portal:

- **The desktop,** scaled to fit;
- **a close button** at the top right (the reference's "shrink" corner);
- **a pill** at the bottom: "Watching" and "Take control".

**Phases,** shown in the middle until the desktop appears. These are the states in the issue:

| Phase | When | Shown |
| --- | --- | --- |
| creating | the container doesn't exist yet | "Setting up the computer…" |
| waking | `POST /bots/:id/computer/wake` is running | "Waking up…" |
| connecting | the VNC connection is opening | "Connecting…" |
| settled | connected: the desktop shows | the desktop |
| asleep | the connection ended (the container stopped) | "The computer is asleep." and a "Wake" button |
| failed | waking or connecting failed | the reason, and "Try again" |

**Watching or in control.**

- **Watching** (the default): view-only. The user's mouse and keys don't reach the desktop.
- **Take control:** hands keyboard and mouse to the desktop, and focuses it. "Watching" gives them back.
- **The keyboard.** Escape closes the view while watching. While in control, Escape belongs to the desktop, so the user
  presses "Watching" first, with Tab or the mouse.

**Closing** ends the VNC connection. The container keeps running; #29 puts it to sleep.

### The VNC client: noVNC

**The new dependency:** `@novnc/novnc` 1.7.0.

- **Why this one.** It's the standard browser VNC client (RFB over WebSocket), with no dependencies of its own.
  MPL-2.0 is file-level copyleft and allows use unmodified in a closed app. Writing an RFB client ourselves would be
  far more code to maintain.
- **Pinned exactly.**
- **Types.** A small declaration (`app/src/renderer/src/computer/novnc.d.ts`) types the parts we use (`RFB`:
  `viewOnly`, `scaleViewport`, `focus`, `disconnect`, its events).

### Plumbing

- **Gateway client:** `botComputer(botId)` and `wakeBotComputer(botId)`.
- **IPC:** the same two calls.
- **CSP:** `connect-src` also allows `ws://127.0.0.1:*`, the published desktop ports. They're local only, and each
  is behind its password.

### Look and feel

- **Tokens only.**
- **The pill** follows the reference: a dark rounded bar, with the active choice as a light pill.
- **Every control has a visible focus state.**
- **Reduced motion:** no transitions.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| The card shows the computer and its state | `computer-view.test.ts`: the card label per status (folder, absent, asleep, awake); manual check |
| Opening shows the live desktop, watching only; Take control and back | `computer-view.test.ts`: the phase machine (waking → connecting → settled; disconnect → asleep; errors → failed) and that viewOnly follows the choice; manual check in the built app with a container bot: the desktop shows; keys and clicks reach it only in control |
| Keyboard and reduced motion | manual check: Tab reaches close, Watching, Take control; Escape closes while watching; tokens test (no literals) |

## Found in the manual check, and changed

- **Waking waits for the desktop.** It answered as soon as the container started, before websockify listened, so
  the view sometimes opened too early ("Couldn't reach the desktop"). A check of the host port isn't enough: Podman's
  port forwarder accepts connections on this computer before anything listens inside. So `desktop()` now waits, inside
  the container (`bash` `/dev/tcp`, every 200 ms, up to 15 s), until the desktop listens.
- **A grey background,** as in the reference, not X's black. It's set after openbox starts (openbox paints the root
  black as it starts), in the foreground, so `wait -n` isn't ended by a finished helper.

## Review changes

- **The card's button** is styled as the row it replaces: full width, no border, a hover fill.
- **Stale replies.** A status read for a bot no longer shown is dropped, so the card can't show another bot's state.
  A failed read is logged.
- **Only a local gateway.** The live view is offered only when the gateway runs on this computer: the desktop's
  address (`127.0.0.1`) means the machine the gateway runs on. With an attached remote gateway the card stays
  informational.
- **Ready means both:** x11vnc (5900) and its WebSocket (6080). websockify can listen before x11vnc does, and then
  closes the client. The wait also stops when the request ends.
- **The dialog keeps focus.**
  - Tab cycles through its controls.
  - Escape closes while watching wherever focus is, even after a click on the desktop left it on the page.
  - Closing returns focus to the card.
- **Reduced motion.** The pill's transition uses `--duration-fast`, which the theme sets to 0 under reduced motion.

## Manual check (2026-11-28)

In the built app, isolated profile and data dir, in container mode on the owner's Podman, with a bot on the fake
provider:

1. **The card.** The bot panel's Computer card is a button, "Bot's computer · Not started". It opens the view.
2. **The view.**
   - It went from "creating" to the desktop: 1280×800 scaled to fit, with the taskbar (desktop name, window list,
     clock), and "Watching" selected.
   - An `xterm` the bot opened in its container appeared on it.
   - `file://` counts as a secure context for noVNC.
3. **Control.**
   - With **Take control,** typing `touch /tmp/typed-in-control` (real key events) into the bot's terminal created
     the file in the container.
   - Back on **Watching,** typing the same with `…-while-watching` reached nothing.
4. **The keyboard.** Tab moves from the close button to "Watching" to "Take control"; Escape closes while watching.
   The card then read "Awake".
5. **Asleep.** After the app quit (the container stopped), the card read "Asleep". Opening it went from waking to
   the desktop, with the grey background (sampled `90,90,90`).
6. **Quitting** stopped the container and left no app process.
7. **After the review.**
   - The card renders as a flat row, like the Model rows.
   - Tab stays in the dialog.
   - Escape closes it even with focus on the page.
   - Focus returns to the card.

