# #174 7-18 Responsive UI: phone and narrow windows

Issue: #174 · Milestone: Phase 7 · Every device, any backend · Requirements: P-PLAT-1, P-PLAT-6, FR-MO-1, FR-MO-5 ·
Design: TRD §2.8, `design/source/mobile/` · References: `reference/screens/mobile/`, `reference/screens/narrow/`

## Goal

The same `packages/ui` screens work on a phone and in a narrow window, as the reference screens show, so the web and
mobile shells can use them. The desktop at 1000px and wider doesn't change at all (owner's choice: the desktop review captures are 1040px wide).

## Scope

- In: the layout rules from `design/source/mobile/mobile.css` and the phone controls from `extras.js` as real
  component code in `packages/ui`:
  - breakpoint tokens `--bp-phone: 640px` and `--bp-desktop: 1000px`, with matching TypeScript constants
  - phone (< 640px): the rail as a drawer opened from a menu button in the chat header; the bot panel and Settings
    full screen; the bot menu and the new-bot dialog as bottom sheets; message actions (reactions, reply in a thread,
    copy, edit, delete: whichever the row already offers) in a bottom sheet opened by a long press; the composer
    above the safe area; phone onboarding spacing
  - narrow (640–999px): the rail stays, the bot panel slides over the chat instead of narrowing it
  - review captures at 390×844 and 820×1180 beside the matching reference screens
- Out (and where it goes):
  - "Where should your bots run?" onboarding step (the first-run choice issue, P-PLAT-2) and the full-screen bot
    computer view on phones (the screen gateway issue); their reference screens are listed but not captured here.
  - Pull to refresh, push, deep links, safe-area work inside native shells (the mobile shell issue).
  - The 720×900 and 1024×768 references: covered by the same narrow rules; captured if time allows, not required.

## Design

- **Breakpoints.** CSS custom properties can't be used inside `@media`, so the tokens live in `tokens.css` as the
  documented source, `packages/ui/src/theme/breakpoints.ts` exports `BP_PHONE = 640` and `BP_DESKTOP = 1000`
  plus `useLayout(): "phone" | "narrow" | "desktop"` (a `matchMedia` hook), and a test checks the CSS media queries
  and the constants agree with the tokens.
- **CSS.** Each rule moves into the stylesheet of the component it styles (`shell.css`, `chat.css`, settings,
  onboarding), inside `@media (max-width: 639px)` or `@media (min-width: 640px) and (max-width: 999px)`. Nothing
  outside those queries changes, so desktop rendering stays byte for byte the same. Colors, spacing and type come
  from tokens; `prefers-reduced-motion` turns the drawer and sheet transitions off.
- **Drawer.** `App` keeps `drawerOpen`; a `PhoneMenuButton` in the chat header (hidden above 639px with
  `display: none`, so it takes no space) toggles it; the shell gets `data-drawer`. A scrim closes it; choosing a bot,
  a room or a sidebar action closes it; Escape closes it and gives focus back to the menu button; focus moves into
  the drawer when it opens.
- **Bottom sheets.** One `Sheet` component (scrim, `role="dialog"` or `menu`, focus trap, Escape and scrim close).
  The bot menu and the new-bot dialog become sheets on phones through CSS on their existing elements; the message
  actions sheet is new and uses the bot menu's classes.
- **Long press.** `useLongPress(onLongPress, {ms: 500, moveTolerance: 10})` on pointer events, only when the layout
  is `phone` and the pointer is touch or pen; it cancels on move, scroll or pointer up, and suppresses the click and
  the native context menu that follow. The same actions stay reachable by keyboard: on a phone layout, a focused
  row opens the sheet with the context-menu key or Shift+F10.
- **Review.** `app/src/main/review.ts` gets scenes with a per-scene window size: phone chat, drawer, bot panel, bot
  menu, new bot, settings, search, message actions, approval card, error, welcome; tablet chat, bot panel, settings.
  Each names its reference screen. The existing 30 scenes keep their size and order.

## Interfaces

- `packages/ui/src/theme/breakpoints.ts`: `PHONE_MAX`, `DESKTOP_MIN`, `layoutFor(width)`, `useLayout()`.
- `packages/ui/src/shell/Sheet.tsx`, `packages/ui/src/shell/PhoneMenuButton.tsx`, `packages/ui/src/chat/MessageSheet.tsx`,
  `packages/ui/src/chat/long-press.ts`.
- `ReviewScene.size?: { width: number; height: number }`.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Breakpoint tokens | `breakpoints.test.ts`: tokens, constants and every `@media` width in `packages/ui` agree; `layoutFor` edges (639, 640, 999, 1000) |
| Drawer, sheets, long press | `long-press.test.ts` (fires after the hold, cancels on move or early release, ignores mouse, suppresses the click); review captures |
| Phone and narrow layouts match the references | Manual: the new captures beside `reference/screens/mobile` and `narrow` in `review/out/index.html`, differences noted in the PR |
| Desktop unchanged | Manual: the 30 existing captures byte-identical to `main`'s (`cmp`) |
| Keyboard, focus, reduced motion | Manual at 390×844: Tab into the drawer, Escape closes and returns focus, sheet traps focus, Shift+F10 opens message actions; reduced motion has no transitions |

`tokens.test.ts` keeps holding: no color literals or inline styles in the new code.

## Risks and open questions

- Byte-identical desktop captures rule out touching any shared rule; if a component needs new markup on the desktop,
  it must not render a box there (`display: none` or not rendered above 639px).
