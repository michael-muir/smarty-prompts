# #169 Browser tools

Issue: #169 · Milestone: Phase 7 · Every device, any backend · Requirements: FR-SB-6, P-BOX-5, NFR-SEC-5 ·
Design: TRD §2.5, §2.6

## Goal

A bot can browse in its computer's Chromium the way a person would. It can open a page, read it as a short list of
what's there, and click, type and choose. It drives that same browser over DevTools, which never leaves the sandbox.

## Scope

- In:
  - The shared image gets Chromium, started by `desktop.sh` with DevTools on the sandbox's 127.0.0.1:9222 and a
    profile that persists in the bot's workspace.
  - `/opt/smarty/cdp.py`, a small DevTools client using the Python standard library, which the image already has.
  - `server/src/sandbox/browser.ts`: `SandboxPageBrowser` over `provider.exec`.
  - `server/src/tools/browser.ts`: `browser_navigate`, `browser_snapshot` and `browser_act`.
- Out:
  - Registering the tools in a run's tool list. As with the screen tools, the tool layer does that.
  - Cloud sandboxes: they get the browser once they boot the shared image (see the cloud desktop note in the #170
    follow-up).
  - Downloads and file uploads through the browser, and more than one tab.

## Design

**Why exec, not a port.** The gateway never connects to DevTools. Every browser call is one `exec` of
`python3 /opt/smarty/cdp.py`, with the request as JSON on the command line. The script talks to
`ws://127.0.0.1:9222` inside the sandbox and prints one JSON result. DevTools is bound to the sandbox's loopback and
published nowhere (NFR-SEC-5). Any provider that can `exec` gets the browser.

**cdp.py** does four things:

1. It finds the page target from `http://127.0.0.1:9222/json`, or makes one with `/json/new`.
2. It opens the target's WebSocket: a stdlib socket with the WebSocket handshake and masked frames.
3. It sends DevTools commands and waits for their ids.
4. It handles three requests:
   - `navigate {url}`: `Page.navigate`, then waits for `document.readyState === "complete"` (at most 20 s).
     Returns `{url, title}`.
   - `snapshot {}`: a `Runtime.evaluate` script. It gives each visible link, button, input, select, textarea and
     `[role]` element a `data-smarty-ref` number, and returns `{url, title, text, elements: [{ref, role, name,
     value?}]}`. The page text is trimmed to 8,000 characters and the elements to 200.
   - `act {ref, action: click|type|press|select, text?}`:
     - click: scroll into view, then `click()`.
     - type: focus, then `Input.insertText`.
     - press: `Input.dispatchKeyEvent` for Enter, Tab, Escape, Backspace and the arrow keys.
     - select: set the value and fire `change`.
     - Then it returns the new `{url, title}`.

**Server side.** `SandboxPageBrowser` checks the input:

- Only `http`, `https` and `about:blank` URLs.
- `ref` is an integer.
- `text` is at most 4,000 characters.
- The action is one of the four.

It runs the script with a 30 s timeout, parses its JSON, and turns `{error}` into a message the model can act on
("Take a snapshot first", "No element with ref 12"). The tools:

| Tool | Approval |
| --- | --- |
| `browser_snapshot` | none: it only reads |
| `browser_navigate` | ask |
| `browser_act` | ask |

Results are text: the snapshot is formatted as lines `[ref] role "name"`.

## Interfaces

```ts
interface SandboxPageBrowser {  // types.ts already declares the field; this replaces devtoolsUrl
  navigate(h, url, signal): Promise<{ url: string; title: string }>;
  snapshot(h, signal): Promise<PageSnapshot>;
  act(h, act: { ref: number; action: "click" | "type" | "press" | "select"; text?: string }, signal): Promise<{ url: string; title: string }>;
}
function browserTools(browser: SandboxPageBrowser, handle: SandboxHandle): Tool[];
```

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Tools drive the sandbox's Chromium over DevTools on its loopback | `browser.test.ts`: `cdp.py` run with Python against a fake DevTools server (a Node WebSocket server speaking the CDP messages it uses). Navigate, snapshot and act send the expected commands and return the expected JSON. Skipped where Python 3 isn't installed |
| Server side | `browser.test.ts` with a fake provider: argv, input checks (refused before anything runs), error messages, tool output format and approvals |
| Never published (NFR-SEC-5) | the image starts Chromium with `--remote-debugging-address=127.0.0.1`. Nothing in the gateway opens a port or a connection to it (it only uses `exec`) |
| Manual | on a real Docker sandbox: snapshot about:blank, navigate to a local page, act on a link |

## Risks and open questions

- The image grows by Chromium (about 300 MB). It's needed for P-BOX-5 anyway.
