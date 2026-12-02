# Screen and browser tools in runs

Refs: #167 (shared desktop), #169 (browser tools), #164 (tool layer), #165 (computer-use hand-off)

## Goal

A bot whose computer is a container with a desktop gets the screen tools (`screenshot`, `screen_actions`) and
the browser tools (`browser_navigate`, `browser_snapshot`, `browser_act`) in every run, behind the approval
policy. A model that can read images gets the screenshot itself, not just the path where it was saved.

## Design

- **`RunComputer`** (in `server/src/types.ts`, the shared contracts, with `ScreenAction` moved there from
  `sandbox/desktop.ts`, which re-exports it):
  - `screen?: { screenshot(signal), act(actions, signal) }`;
  - `browser?: { navigate(url, signal), snapshot(signal), act(action, signal) }`;
  - both already bound to the bot's sandbox.
- **`RunRequest.computer?: RunComputer`.** The gateway fills it for a run whose computer is a container:
  - the handle comes from the run's `SandboxRef` and workspace;
  - the screen goes through `SharedDesktop` (with the same `ControlLeases` as the screen gateway, so Take
    control still stops the bot's actions);
  - the browser goes through the Docker sandbox provider's `ExecPageBrowser`;
  - `main.ts` wires these when containers are available. Plain-folder bots get nothing.
- **Tool layer:**
  - `screenToolsFor(control)` and `browserToolsFor(control)` build the tools from a bound control. The existing
    `screenTools(desktop, handle)` and `browserTools(browser, handle)` become thin wrappers, so their tests stay
    as they are.
  - `offeredTools` adds the tools when `req.computer` has them.
  - Approval is unchanged: looking and reading run without asking; acting and navigating ask (#164's policy).
  - The screen tools keep `screen: true`, so a main model without images gets `enter_computer_mode` (#165)
    instead.
- **Images:**
  - `ToolResult` gets an optional `image: { data: Uint8Array; mimeType: "image/png" }`, and `screenshot` sets it.
  - `runToolCall` passes it on with the result.
  - The Pi provider adds it to the tool result as an image part when the model's capabilities include `images`,
    and as text only otherwise.
  - The built-in loop keeps text only and never saves image bytes in its sessions.
- **What changes for the user:** a container bot can now use its own desktop and browser. Each action and each
  page it opens asks first, like any other change.

## Test plan

| Check | Shown by |
| --- | --- |
| A container run offers the screen and browser tools; a plain-folder run doesn't | `computer tools: offered with a computer, not without` |
| Acting and navigating ask; looking doesn't | `computer tools: screen_actions and browser_navigate ask, screenshot and snapshot don't` |
| An image-capable model gets the screenshot as an image | `computer tools: Pi sends the screenshot as an image part to a model that reads images, text otherwise` (model emulator) |
| Take control still blocks actions | existing `desktop.test.ts` passes unchanged |
| No regressions | existing `browser.test.ts` and `desktop.test.ts` pass unchanged |
