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
