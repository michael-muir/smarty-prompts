# #160 7-4 Accounts, sessions, devices and pairing

Issue: #160 · Milestone: Phase 7 · Every device, any backend · Requirements: FR-GW-2, FR-GW-4, FR-GW-5, FR-GW-6,
NFR-SEC-3, NFR-SEC-4 · Design: TRD §2.3 · Builds on: #159 (`/api/v1`, `GATEWAY_HOST`)

## Goal

People reach their gateway from other devices safely: an account signs in from a browser, phones and other
computers pair with a QR code, and every way in can be revoked. A gateway without accounts keeps working as today,
for the desktop app on this computer and devices it paired.

## Scope

- In:
  - `server/src/auth/`: the store (`node:sqlite`), passwords, tokens, pairing, and the request check.
  - Routes under `/api/v1/auth/…`, `/api/v1/devices…`, `/api/v1/pairing…`.
  - The request check in `http.ts` replacing today's single-token check, keeping `GATEWAY_TOKEN` (the desktop
    launch token) working.
  - The bind rule: beyond loopback only with an account or `GATEWAY_TOKEN`.
- Out (and where it goes):
  - Settings › Account and the pairing screen in the UI, QR rendering, storing the device token in the keychain or
    secure storage (the client and shell issues that follow, and #158's `Platform`).
  - TLS and the reverse proxy guide (FR-GW-2's HTTPS part: its own issue, `docs/self-host.md`).
  - Push registrations (the push issue; the table is created then, not now).
  - Several accounts with roles or sharing: one owner account per gateway now; the schema allows more later.
  - Password reset by email (there is no mail). Reset is a command on the gateway's machine (below).

## Design

### Store

`DATA_DIR/gateway.db` through `node:sqlite` (`DatabaseSync`), built into Node, so no new dependency. WAL mode,
one connection, schema version in `PRAGMA user_version` with forward-only migrations in code. Tables:

| Table | Columns |
| --- | --- |
| `accounts` | `id`, `name` (unique, case-folded), `password_hash`, `created_at` |
| `sessions` | `id`, `account_id`, `token_hash` (unique), `kind` (`cookie` \| `device`), `device_id?`, `created_at`, `last_seen_at`, `expires_at?` |
| `devices` | `id`, `account_id?`, `label`, `platform` (`desktop` \| `web` \| `ios` \| `android` \| `other`), `created_at`, `last_seen_at` |
| `pairing_codes` | `code_hash` (unique), `created_by_session`, `expires_at`, `used_at?` |

The file and the data folder keep the gateway's existing owner-only permissions. Synchronous calls are fine: each
is a single indexed row read or write.

`node:sqlite` is marked experimental in the Node versions the gateway runs on (23.6+ in development, Electron's
Node in the installed app). Check before building: that it loads without a flag on Electron 45's Node, and that
the experimental warning is quiet in the logs. If it needs a flag, the app's gateway launch adds it; if it isn't
there at all, stop and ask the owner (the alternative is a JSON file store behind the same interface).

### Passwords and tokens

- Passwords: `crypto.scrypt`, N=2^15, r=8, p=1, 16-byte random salt, 32-byte key, stored as
  `scrypt$15$8$1$<salt b64url>$<key b64url>` so parameters can rise later. Compared with `timingSafeEqual`.
  Minimum 10 characters; no other composition rules. The scrypt call runs async with `maxmem` set so it can't
  block the event loop.
- Tokens (session cookie, device token): 32 random bytes, base64url. Only their SHA-256 is stored. Pairing codes:
  8 characters from an unambiguous alphabet (no 0/O/1/I), stored as SHA-256, single use, 10 minutes.
- Sign-in failures: a per-account and per-address limit (5 tries, then a growing wait up to 15 minutes), kept in
  memory. Same message for an unknown name and a wrong password.

### How a request is let in

One pure function decides from the request's credentials and the gateway's state; `http.ts` only gathers the
inputs. In order:

1. `Authorization: Bearer <token>` equal to `GATEWAY_TOKEN` (the desktop app's launch token): allowed, as today.
2. `Authorization: Bearer <device token>` whose hash matches a live `device` session: allowed; `last_seen_at`
   updated at most once a minute.
3. Cookie `sp_session=<token>` matching a live `cookie` session: allowed for safe methods; for anything else the
   request must also carry `X-SmartyPrompts: 1` (a header a cross-site form can't add) and pass the existing origin
   check. The cookie is `HttpOnly; SameSite=Strict; Path=/; Secure` (Secure dropped only on loopback HTTP).
4. Otherwise 401, except the routes that make credentials: `POST /auth/setup` (only while there is no account,
   and only from loopback), `POST /auth/sign-in` and `POST /pairing/redeem`. (`GET /health` keeps needing credentials when a token or an
   account is set: the desktop app relies on it to tell a gateway that isn't its own.)

Local mode (FR-GW-6): with no account, steps 1 and 2 still work (the desktop app and devices it paired) and nothing
else does. Without `GATEWAY_TOKEN` and without accounts the gateway stays loopback-only and open to loopback as
today, so `npm run dev` and the tests are unchanged.

Bind rule (FR-GW-2, extends #159's `checkBind`): a non-loopback `GATEWAY_HOST` needs an account or
`GATEWAY_TOKEN`. Plain HTTP beyond loopback logs a warning that it should sit behind HTTPS; enforcing HTTPS comes
with the TLS issue.

### Routes (all under `/api/v1`)

| Method | Path | Who | Body → result |
| --- | --- | --- | --- |
| POST | `/auth/setup` | loopback, no account yet | `{name, password}` → 201 `{account}`; sets the cookie |
| POST | `/auth/sign-in` | anyone | `{name, password, device?: {label, platform}}` → `{account}` + cookie, or with `device`: `{account, deviceId, token}` |
| POST | `/auth/sign-out` | signed in | ends this session |
| GET | `/auth/me` | signed in | `{account, session: {kind, deviceId?}}` |
| PUT | `/auth/password` | signed in | `{current, next}` → 204; ends every other session |
| GET | `/devices` | signed in | `[{id, label, platform, createdAt, lastSeenAt, current}]` |
| DELETE | `/devices/:id` | signed in | 204; its sessions end at once (open streams close) |
| POST | `/pairing` | signed in, or the launch token | `{code, expiresAt, url}`; `url` is `smartyprompts://pair?gateway=<url>&code=<code>` |
| POST | `/pairing/redeem` | anyone with a code | `{code, label, platform}` → `{deviceId, token}`; the code is spent |

The gateway address in the pairing URL comes from a new `GATEWAY_PUBLIC_URL`, else the request's own origin.
Responses never contain a token except the one being issued, and tokens never reach logs, errors or the
transcript.

Revoking ends live SSE streams for that session: the stream registry keeps the session id it was opened with and
closes those streams when it's revoked.

### Recovery

`node server/src/main.ts reset-password <name>` (on the gateway's machine, reads the new password from stdin)
sets a new password and ends every session of that account. Paired devices survive unless removed.

## Interfaces

- `server/src/auth/store.ts`: `AuthStore` (open, migrate, accounts, sessions, devices, pairing codes).
- `server/src/auth/passwords.ts`: `hashPassword(pw, signal)`, `verifyPassword(pw, stored, signal)`.
- `server/src/auth/tokens.ts`: `newToken()`, `hashToken(t)`, `newPairingCode()`.
- `server/src/auth/access.ts`: `decideAccess(input): {allowed: true, who} | {allowed: false, status}`, pure.
- Shared types (`Account`, `DeviceSummary`, `PairingOffer`) in `server/src/types.ts` (they move with it to
  `packages/contracts`).
- `HttpDeps.auth?: AuthStore`; env `GATEWAY_PUBLIC_URL`.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| node:sqlite store | `auth-store.test.ts`: migrate a new file and an old version, unique names, expiry, revoke |
| scrypt passwords | `passwords.test.ts`: round trip, wrong password, parameters in the stored string, abort |
| Session cookie and device tokens, stored hashed | `auth-http.test.ts`: sign-in sets an HttpOnly SameSite=Strict cookie; device sign-in returns a token; the database holds only hashes; sign-out and revoke end access and close a live stream; cookie writes need the header |
| QR pairing codes | `pairing.test.ts`: code made by a signed-in client or the launch token, redeemed once, refused after 10 minutes or a second time, URL shape |
| Loopback-only without accounts | `access.test.ts` (the decision table) and `bind` tests: no account + non-loopback host refused; launch token and paired devices work with no account; setup only from loopback |
| NFR-SEC-3/4 | tests above, plus: same error for unknown name and wrong password; rate limit; no token in logs (captured console) |

Offline and deterministic: an injected clock for expiry and rate limits, temp data dirs removed in `finally`.

## Risks and open questions

- `node:sqlite` availability and warnings on Electron's Node (see Store); checked first, escalated if it fails.
- One owner account per gateway is an assumption from the PRD's single-person use; more accounts would need roles.
