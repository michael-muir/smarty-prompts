# #177 Push on the phone (client side)

Issue: #177 · Milestone: Phase 7 · Requirements: P-PLAT-4, FR-MO-2, FR-IND-2 · Builds on: `177-push.md`
(server side), #176 (mobile shell, PR #236)

## Goal

A paired phone gets a notification when a bot needs it or has finished something. Tapping it opens that chat at
that entry. The notification carries only ids; the phone fetches the words from the gateway.

## Scope

- In:
  - **Registration:** after pairing and on each start, the phone registers its push target with
    `PUT /api/v1/devices/current/push {kind, target}`, and clears it (`DELETE`) when it unpairs.
    - Android, by default: UnifiedPush. The phone asks the distributor installed on it (the ntfy app, or any
      UnifiedPush distributor) for an endpoint and registers it as `ntfy`.
    - FCM (Android) and APNs (iOS): the code paths are there, through `@capacitor/push-notifications`, and are
      used only when `GET /push/settings` says the gateway has them configured. With neither, iOS doesn't register.
  - **On receipt:** the payload is `{event, botId, entryId?, runId?}`. The phone fetches the entry
    (`GET /bots/:id/transcript?since=…`) and shows a local notification: the bot's name and a short line built from
    the entry ("Nova needs your approval: Run echo hello"), never more than the entry already shown in the app.
    - If the fetch fails (offline, signed out), it shows a plain line from the event ("Nova needs you").
  - **Opening a chat:** tapping the notification, or opening `smartyprompts://bot/<id>?entry=<id>`, opens that
    bot's chat scrolled to the entry, highlighted as search results are. This needs one new `Platform` hook,
    `onOpenChat(listener)`, which the UI subscribes to and the shells call.
  - **Tests:** pure parts with node:test; an Android emulator Maestro flow with the push emulator; iOS build only
    (unsigned), as for #176.
- Out:
  - Web push in the browser (the web shell can subscribe through a UnifiedPush distributor later).
  - Notification settings per event and quiet hours.

## Design

- `mobile/src/push.ts`: chooses the kind (`ntfy` when a distributor answers; else `fcm`/`apns` if the gateway has
  them; else none), registers, and keeps the target current (a new endpoint or token re-registers).
- `mobile/src/notify-text.ts`, pure: the line for each event from the fetched entry, capped at 120 characters, with
  secrets never present because the entry text already passed the gateway's redaction.
- `packages/ui`: `App` subscribes to `platform().onOpenChat?.((botId, entryId) => …)` and reuses the palette's
  jump (select the bot, open the thread if the entry is in one, scroll and highlight).
- Native: the UnifiedPush connector on Android (see the decision below); `@capacitor/push-notifications` 8.1.3 for
  FCM and APNs; `@capacitor/local-notifications` 8.x for showing what arrived, since UnifiedPush and data-only FCM
  messages don't show anything themselves.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Registers its target with the gateway, ntfy by default | `mobile/test/push.test.ts` (kind choice; re-register on a new target; DELETE on unpair) |
| APNs/FCM only when the gateway has them | `push.test.ts` with `GET /push/settings` answers |
| Fetch by id, show the notification | `mobile/test/notify-text.test.ts` (each event; the fallback line; the cap) |
| `smartyprompts://bot/<id>?entry=` opens that chat at that entry | `packages/ui` test of the jump; Maestro flow taps the notification |
| Emulator flow | `mobile.yml` Android job: the gateway sends to the push emulator's ntfy topic, the phone shows it, tapping opens the entry |

## Owner decisions (2026-12-02)

1. **Our own Android plugin.** A small Kotlin Capacitor plugin in `mobile/android/app` around the official
   `org.unifiedpush.android:connector`, pinned at 3.3.5 (2026-08-22; 3.3.6 is under two weeks old). Kotlin comes
   from the Kotlin Gradle plugin, pinned. It is built and tested only in CI.
2. **A distributor in CI only.** The Android job installs the ntfy app's F-Droid release APK, v1.25.2, checked
   against its SHA-256 (`8a1075c0963caa1e0dc404996531bc641cb2b982f92a4bc692d4999f9eb53f39`), and points it at the
   test server. Real users who have no distributor see a hint in Settings telling them to install one (ntfy, for
   example).

The test server: the push emulator from #177 records what the gateway sends, but it doesn't serve the
subscriptions the ntfy app opens. So the Android job also runs a pinned ntfy server binary (v2.38.0) on the runner
as the distributor's server. The gateway sends to it exactly as it would to the emulator. Nothing leaves the runner.

## Plugin

- `UnifiedPushPlugin` (`@CapacitorPlugin(name = "UnifiedPush")`):
  - `register()` uses the saved distributor, or the default one (the connector's link activity, or the only one
    installed), then registers. It resolves `{distributor: false}` when there's none.
  - `endpoint()` returns the last endpoint, which is kept in the app's preferences.
  - `unregister()`.
  - Events: `endpoint {url}`, `message {content}`, `unregistered`.
- `PushReceiver` (a `PushService`) keeps the endpoint and tells the plugin. On a message it posts the notification
  itself, so it works with the app closed. The line is built from the event (for example "A bot needs your
  approval") because the payload has ids only. Tapping it opens `smartyprompts://bot/<id>?entry=<id>`, and the app
  fetches the entry then.
- The notification permission (Android 13+) is asked when push is first set up.
