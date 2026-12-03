# #263 UI: bot panel Activity and Library tabs, page viewer

Issue: #263 · Milestone: Phase 8 · Requirements: P-LIB-1, P-LIB-2, P-TSK-1 · Depends on #258, #259, #260

## Goal

The bot panel gets the reference's two tabs under the bot's name: **Activity** (what it is doing: tasks, to-dos,
helpers, routines, plus the panel's existing sections) and **Library** (what it made, with pins). A page opens full
screen in a sandboxed frame, and its share link can be copied.

## Scope

- In: the tab bar, a Tasks section and a Helpers section in Activity, the Library tab, the full-screen viewer, Copy
  link, the gateway calls behind them, review scenes.
- Out: asking about a page in chat from the viewer (the person can name it in chat; the bot finds it with
  `library_list`). Live task updates over `/tasks/events` in the desktop (the panel reads tasks again while the bot
  runs and when a run ends). Network for apps and public links: added in #274, as the viewer's Sharing panel.

## Design

Reference: `reference/screens/30-panel-activity.png`, `31-panel-library.png`.

- **Tabs** (`BotPanel.tsx`): a `role="tablist"` of two small pill buttons centred under the name, like the
  reference. Arrow keys move between them, Home/End jump, focus is visible. Activity is first and selected when the
  panel opens; the choice resets when the bot changes. The panel's existing sections (Computer, Model, Voice chat,
  Routines) are Activity's, so the panel looks as before when nothing else is there.
- **Tasks** (`tasks/BotTasks.tsx`): open tasks and to-dos, each with a round checkbox button ("Mark … done"); the
  newest few done ones under them, struck through. Hidden when the bot has none. Read on open, every 3 s while the
  bot runs, and when a run ends.
- **Helpers**: the last five `subagent_result` entries from the bot's transcript: goal and state. Hidden when none.
- **Library** (`library/BotLibrary.tsx`): pinned items first, then the newest. Each row: a kind icon, the title, the
  kind and the date; a pin button (`aria-pressed`) and Open. Empty: "Pages, files, and apps this Bot makes show up
  here", centred, as in the reference.
- **Viewer** (`library/PageViewer.tsx`): a full-screen dialog (portal, `aria-modal`, Tab stays inside, Escape
  closes, focus returns to Open). Pages and apps load in `<iframe sandbox="allow-scripts" src>` (no
  `allow-same-origin`) from a **view link**: `POST /bots/:id/library/:item/view` returns
  `/api/v1/library/:bot/:item?view=<token>`, a 10-minute capability for that one item (the frame can't send the
  gateway's token). The gateway serves it with the item CSP (`default-src 'none'`, inline scripts, `sandbox
  allow-scripts`), so scripts run in an opaque origin with no network; `frame-ancestors` is widened only to the app's
  own origins (`'self' file: http://localhost:* capacitor://localhost https://localhost`). The desktop renderer's CSP
  gains only `frame-src http://127.0.0.1:* https:`; its `script-src` is unchanged. (A `srcdoc` frame inherited the
  app's `script-src 'self'`, so page scripts never ran.) Docs render as Markdown; files as preformatted text. The top bar has the title, Copy link and Close.
- **Copy link**: `GET /bots/:id/library/:item/share`; a path is made absolute with the gateway's address. "Link
  copied" shows for a moment (no motion).

New gateway calls: `listLibrary`, `pinLibraryItem`, `shareLibraryItem`, `libraryContent`, `listTasks`,
`setTaskState` (client, call table, IPC checks, review answers).

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Activity tab: tasks, to-dos, subagents, routines | `panel-tabs.test.ts` › tasks split open/done; helpers from the transcript; review scene `panel-tasks` |
| Library tab with pins | `panel-tabs.test.ts` › library order; review scene `panel-library` (reference 31) |
| Full-screen viewer in a sandboxed frame | `library.test.ts` › view link; `panel-tabs.test.ts` › sandbox; manual check in the running app |
| Mark done from the UI | `panel-tabs.test.ts` › the checkbox's change; manual check with the app |
| Share link copy | `panel-tabs.test.ts` › a path becomes absolute on the gateway |
| Keyboard and focus | `panel-tabs.test.ts` › arrow, Home and End move between tabs; manual check of focus rings |

Manual checks: screenshots of the three new scenes against the references, light and dark; reduced motion (nothing
moves); the existing `panel` scene differs only by the tab bar.

## Risks and open questions

- Owner decision (made, #274): an app keeps its opaque origin; the person may let it use the internet.
