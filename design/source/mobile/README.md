# Phone and narrow-window reference screens

The proposed phone, tablet and half-width layouts for Phase 7, captured from the real desktop app with
`mobile.css` laid over it. Every face, bubble, card and control is the app's own component, so the screens
keep its look. Only the layout changes, plus a few new screens built from existing classes in `extras.js`
(the phone menu button, message actions sheet, "Where should your bots run?" and the bot's computer).

Output: `reference/screens/mobile/*.png` (390×844) and `reference/screens/narrow/*.png`
(820×1180, 720×900, 1024×768).

## Regenerate

```bash
cd app && npx electron-vite build
node ../design/source/mobile/seed.mjs <temp>/data
DATA_DIR=<temp>/data npx electron . --remote-debugging-port=9411 --user-data-dir=<temp>/ud
# in another shell, once the window is open (onboard it once, or set onboarded in its settings):
node design/source/mobile/capture.mjs 9411            # every scene
node design/source/mobile/capture.mjs 9411 mobile/06  # scenes whose name contains this
```

The script refuses to drive any window but SmartyPrompts on that port.

## Layout rules

| Width | Layout |
| --- | --- |
| Under 640px (phone) | One column. The rail becomes a drawer from a menu button; the bot panel, Settings and the bot's computer take the whole screen; menus and small dialogs are bottom sheets; message actions open with a long press. |
| 640px to 1099px (tablet, half-width) | The rail stays. The bot panel slides over the chat instead of narrowing it. |
| 1100px and up | The desktop app as it is. |
