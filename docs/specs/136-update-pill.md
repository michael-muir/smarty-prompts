# #136 A small in-app update pill

Issue: #136 · The owner chose option B from the mockups on 2026-11-30

## Goal

The user sees an update download, and is told when it's ready, without opening Settings. The pill is small and never
in the way.

## Scope

- In:
  - the pill;
  - the sidebar icon's progress ring;
  - a confirmation before Restart when bots are working.
- Out: release notes, and changing how updates download (#134).

## Design

### The pill

A one-line pill sits low in the chat's left corner, just above the composer. It moves up as the composer grows, and
holds a ✕ to hide it.

| Status | Pill |
| --- | --- |
| downloading | "Updating · 42%" and a thin bar |
| ready | "Update ready" and a **Restart** button |
| available (macOS) | "Update out" and a **Download** button |
| anything else | none |

- `updatePill(status, hidden)` in `app/src/shared/updates.ts` decides it. It's pure.
- Hiding the pill hides that step of that version (`key`, such as `downloading:0.2.0`). So hiding the download still
  shows "Update ready" once, when there's something to do, and a new version shows again.
- Hidden pills are remembered for the session only. A ready update installs on quit anyway.
- The pill isn't a live region for each percent, which would chatter. Its text is announced when it appears and
  when it becomes "Update ready" (`role="status"` on a label that changes only then). The percentage is in a
  separate `aria-hidden` element.
- The bar's width moves without a transition when reduced motion is set.

### The sidebar

- `sidebarUpdate(status)` now also covers downloading, as `{ label, percent }`.
- While an update downloads, the update button draws a progress ring round its icon. Its label reads
  "Downloading update 0.2.0: 42%".

### Restart

- `restartWarning(names)` gives the confirmation's text when bots are working:
  - one: "Nova is still working. Restarting stops it; it can resume afterwards.";
  - two: "Nova and Pixel are still working. …";
  - more: "3 bots are still working. …".
- With none working, Restart installs at once.
- The pill's Restart and Settings › Updates' Restart to Update both go through it (`App.restartToUpdate`).

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Progress in the pill and the sidebar ring while downloading | `updates.test.ts` (`updatePill`, `sidebarUpdate`); review scene "update-downloading" |
| Ready: Restart installs, asking first if a bot is working | `updates.test.ts` (`restartWarning`); review scene "update-restart"; manual check |
| Hiding the pill keeps that step hidden for that version | `updates.test.ts` |

## Manual check (2026-11-30, Windows)

- **Review scene "update-downloading":** the pill "Updating · 42%" sits just above the composer at the left, with a
  thin blue bar and a ✕. The sidebar's cloud icon has a ring about 42% round. Nothing else on screen moves.
- **Review scene "update-restart":** with Nova working, the pill reads "Update ready" with **Restart**. Clicking it
  opens "Restart to update?", which says "Nova is still working. Restarting stops it; it can resume afterwards.",
  with Cancel and **Restart anyway**.
- **Smoke launch:** `smoke: ok 2 bots`.
- **Still to check with real releases:** the pill moving through a real download, and Restart installing. This is the
  same check as #134's.

## Risks and open questions

- A window that opens after the user hid the pill shows it again. There's one window, so this is rare.
