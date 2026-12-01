# #177 7-21 Push notifications (server side)

Issue: #177 · Milestone: Phase 7 · Requirements: P-PLAT-4, FR-MO-2, FR-IND-2 · Design: TRD §2.8

## Goal

A paired device gets a notification when a bot needs it or has finished something:

- an approval;
- a question or card;
- a finished run;
- a routine's result.

The notification holds only ids. The app fetches the content itself, so nothing private passes through a push
service.

## Scope

- In:
  - the `PushSender` interface and three senders: ntfy/UnifiedPush (the default, self-hostable), APNs and FCM
    (both opt-in and off by default);
  - push registrations stored with the #160 devices;
  - the notifier hooked to the gateway's events;
  - routes;
  - offline emulators for all three services, with recorded fixtures and drift tests.
- Out:
  - the mobile and web apps' push plugins and notification UI (7-20);
  - Web Push with VAPID keys (a browser can subscribe through ntfy/UnifiedPush instead);
  - notification grouping and quiet hours.

## emulate.dev

Checked on 2026-12-01 (`emulate` 0.4.1). Its Apple and Google emulators cover sign-in (OAuth/OIDC), not APNs or
FCM, and it has nothing for ntfy. So all three push services get our own emulators, as VR-2 says. No dependency
is added.

## The real APIs (from each service's public documentation, read 2026-12-01)

- **ntfy / UnifiedPush:** the device gives an endpoint URL (an ntfy topic URL, or any UnifiedPush distributor's).
  - The server `POST`s the message body to it.
  - ntfy answers `200` with `{id, time, expires, event: "message", topic, message}`.
  - UnifiedPush says an endpoint that answers `404` or `410` is gone.
- **APNs:**
  - HTTP/2 `POST /3/device/<token>` on `api.push.apple.com` (or `api.sandbox.push.apple.com`).
  - Headers: `authorization: bearer <JWT>`, `apns-topic: <bundle id>`, `apns-push-type: alert`,
    `apns-priority: 10`. The JWT is ES256 with header `{alg, kid: <key id>}` and claims
    `{iss: <team id>, iat}`, reused for under an hour.
  - Success is `200` with an `apns-id` header.
  - Errors are `{reason}`, with `410` (and `400 BadDeviceToken`) meaning the token is gone; `410` also carries
    `timestamp`.
- **FCM HTTP v1:**
  - An OAuth token comes from the service account's `token_uri`, with `grant_type`
    `urn:ietf:params:oauth:grant-type:jwt-bearer` and an RS256 assertion
    `{iss: client_email, scope: https://www.googleapis.com/auth/firebase.messaging, aud: token_uri, iat, exp}`.
    It returns `{access_token, expires_in, token_type}`.
  - Send with `POST https://fcm.googleapis.com/v1/projects/<project>/messages:send`
    `{message: {token, data, android: {priority: "high"}}}`, which returns `{name}`.
  - Errors are `{error: {code, message, status, details: [{"@type": "...FcmError", errorCode}]}}`. `404` or
    `errorCode: "UNREGISTERED"` means the token is gone.

## Design

```ts
type PushEvent = "approval" | "question" | "run_finished" | "routine_result";
interface PushPayload { event: PushEvent; botId: string; entryId?: string; runId?: string }  // ids only
type PushKind = "ntfy" | "apns" | "fcm";
interface PushSender {
  readonly kind: PushKind;
  enabled(): boolean;
  send(target: string, payload: PushPayload, signal: AbortSignal): Promise<{ ok: true } | { ok: false; gone: boolean; error: string }>;
}
```

### Registrations

`AuthStore` gets migration 2, a `push_registrations` table:

- columns `device_id` (primary key, references `devices` with delete cascade), `kind`, `target`, `created_at`,
  `updated_at`;
- one registration per device, so removing a device removes its registration;
- `setPush`, `clearPush` and `pushTargets()`.

### Senders

- **`ntfy`:** on whenever a device has registered an endpoint.
  - The endpoint must be `https://`, or `http://` on loopback (for local servers and tests).
  - The body is the JSON payload.
- **`apns`:**
  - on only when `push:apns` (`{teamId, keyId, privateKey, bundleId, production}`) is in the secret store;
  - sent over `node:http2`;
  - the alert is a loc key (`PUSH_APPROVAL`, and so on) with `mutable-content: 1`, so the app fills in the text;
  - the ids go in custom keys.
- **`fcm`:**
  - on only when `push:fcm` (the service account JSON) is in the secret store;
  - data-only messages carrying the ids.

Common rules:

- Signing uses `node:crypto` (ES256 in IEEE P1363 form for APNs, RS256 for Google), with no new dependency.
- A send that reports the target gone deletes that registration.
- Other failures are logged without the target or any key, and are never retried in a loop.
- Each send has a 10-second timeout and the notifier's `AbortSignal`.

### Notifier

`PushNotifier.notify(payload)` sends to every registration whose kind is enabled, in parallel. The gateway calls
it:

- when an approval card is pending (`approval`, with `entryId`);
- when a choice or card is pending (`question`);
- when a run ends `finished` or `failed` (`run_finished`, with `runId`; a user's Stop sends nothing);
- when a routine's run ends (`routine_result`, instead of `run_finished`).

A notify never delays or fails a run: it is fire-and-forget, and errors are logged.

### Routes (also under `/api/v1`)

| Route | What |
| --- | --- |
| `PUT /devices/current/push {kind, target}` | Registers this device (device sessions only) |
| `DELETE /devices/current/push` | Unregisters it |
| `GET /push/settings` | `{ntfy: true, apns: {configured}, fcm: {configured}}`, never a key |
| `PUT /push/apns {teamId, keyId, privateKey, bundleId, production}`, `DELETE /push/apns` | APNs credentials to the secret store |
| `PUT /push/fcm {serviceAccount}`, `DELETE /push/fcm` | FCM credentials to the secret store |

### Emulators

Under `server/test/emulators/push/`:

- **ntfy:** an HTTP server that records messages per topic and answers `404` for topics marked gone.
- **APNs:** an HTTP/2 cleartext server. It verifies the JWT's ES256 signature with the matching public key and
  checks `apns-topic`, then answers with the recorded success or error.
- **FCM:** an HTTP server for the token endpoint (it verifies the RS256 assertion) and for `messages:send`.

Recorded fixtures (`fixtures/recorded/*.json`) are transcribed from each service's documented examples, not
captured live, as with #162. The drift tests check two things:

- the senders' parsers read the recorded answers;
- every field the emulators send appears in the recordings.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Approvals, questions, finished runs and routine results notify paired devices | `push: the gateway notifies on an approval, a question, a finished run and a routine result` |
| Payloads carry ids only | `push: payloads hold ids, never text` (the message text and secrets never appear in what the emulators get) |
| ntfy default; APNs and FCM off until configured (FR-IND-2) | `push: APNs and FCM are off without credentials`, `push: ntfy sends to a registered endpoint` |
| APNs and FCM work when configured | `push: APNs sends with a valid ES256 token`, `push: FCM gets a token and sends a data message` |
| Gone targets are dropped | `push: a gone endpoint or token removes the registration` |
| Registrations with devices | `push: registering needs a device session; removing the device removes it` |
| Emulators and drift (VR-2, VR-3) | `push emulator drift: ntfy, APNs and FCM` |
