# #289 Google connectors: Gmail, Calendar, Drive

Issue: #289 · Milestone: Phase 9 · Requirements: FR-INT-1 · Design: TRD §8 (9-10)

## Goal

A person connects their Google account with their own OAuth app, and bots can search, read and draft Gmail, send
mail, list and add Calendar events, and search and read Drive files. Sending and adding always ask first.

## Scope

- In: a shared "own OAuth app" layer (PKCE sign-in, token exchange and refresh, store, provider) that Microsoft
  (#290) reuses; the Google service definition and its eight tools; routes, client calls, IPC checks; the connect
  form with setup steps in Settings › Connected apps; `accessToken(connectionId)` for the Gmail mailbox (#280).
- Out: the Gmail `MailSource` itself (#280, another track); push notifications (Gmail watch); attachments;
  Google Sheets/Docs editing; a hosted redirect for a gateway on another machine (see Risks).

## Design

- `server/src/integrations/own-app/oauth.ts`: PKCE pair (S256), the authorize URL, the code exchange and refresh
  (form-encoded POST, client secret only when the app has one). Pure HTTP over `fetch`, with `AbortSignal`.
- `own-app/store.ts` (`OwnAppStore`): connections in `<dataDir>/own-apps.json` (`id, service, name, clientId,
  groups, account?, bots?, createdAt`). The client secret and the tokens go to the secret store (keychain or the
  encrypted file) through `ChunkedSecrets`, keys `own-app:<id>:client-secret|tokens`; never in the file, logs or
  tool text.
- `own-app/provider.ts` (`OwnAppIntegrations`, an `IntegrationProvider` with id `google`, later `microsoft`):
  - `connect` saves the connection and returns `{kind: "oauth", url}`; scopes are the base (`openid email`) plus
    those of the chosen groups (mail, calendar, files), so a person asks only for what they use.
  - The browser comes back to the existing callback (`http://127.0.0.1:<webhook port>/oauth/callback`, the port
    that stays the same between launches). `handleWebhook` asks each own-app provider whether it `owns(state)`;
    otherwise the MCP connector hub finishes it as before. Pending sign-ins expire after 10 minutes.
  - `accessToken(id, signal)` refreshes 60 s before expiry, one refresh at a time per connection, and saves the
    new tokens; API calls retry once with a fresh token after a 401.
  - `call` checks the bot, then asks through `requestApproval` for every tool that isn't read-only (send, create),
    redacts tokens and the client secret from results and errors, and caps the text.
  - `connections(group)` and `accessToken` are the reuse points for the Gmail mailbox (#280).
- `own-app/google.ts`: endpoints (`accounts.google.com`, `oauth2.googleapis.com`, `www.googleapis.com`;
  `GOOGLE_API_BASE` points all of them at one origin, for the emulator), `access_type=offline&prompt=consent` so
  there is a refresh token, and the tools: `gmail_search`, `gmail_read`, `gmail_draft` (stays in the mailbox, so it
  doesn't ask), `gmail_send` (asks), `calendar_list`, `calendar_create` (asks), `drive_search`, `drive_read`
  (Docs/Slides as text, Sheets as CSV, text files as they are). Mail is built as MIME with header values flattened
  (no CR/LF, so no injected headers) and non-ASCII as RFC 2047.
- Routes (`/api/v1/integrations`): `POST connect` takes `{provider: "google", clientId, clientSecret?, groups}`;
  `GET connections` lists them with `groups`, `account`, `signedIn`; `POST connections/google/:id/sign-in` starts
  a new sign-in; bots and delete as for other connections.
- UI: Google appears in "Find an app" (search "gmail", "calendar", "drive"). Connect opens a form with the setup
  steps, client ID, client secret, the three groups as checkboxes, and an account name; the result links to the
  sign-in page. A connection whose sign-in is gone shows "Needs signing in" and a Sign in button.

## Interfaces

- `AppRef` / `IntegrationApp`: `{ provider: "google" | "microsoft"; clientId: string; clientSecret?: string;
  groups: ("mail" | "calendar" | "files")[] }`.
- `IntegrationConnection` gains `groups?`, `account?`, `signedIn?`; new call `signInIntegrationAgain(provider, id)`.
- `OwnAppIntegrations.accessToken(id, signal): Promise<string>`, `.connections(group?)`, `.api(id)`.

## Dependency

`emulate` 0.15.0 (dev only, pinned): emulate.dev's local Google emulator (OAuth with PKCE, Gmail, Calendar,
Drive) for offline tests, as the owner asked (P-QA-2). It runs on loopback and needs no keys.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| OAuth 2.0 + PKCE with the person's client ID; tokens in the vault; setup steps in the connect dialog | `google-connector.test.ts` "PKCE sign-in…" (S256, offline access, tokens and secret only in the secret store), "a stale access token is refreshed…"; UI: `integrations-view.test.ts` own-app tests and the screenshots in the PR |
| Gmail search/read/draft/send (send asks), Calendar list/create (create asks), Drive search/read | "Gmail search, read and draft run; send asks…", "Calendar list runs, create asks; Drive search and read" |
| Gmail mailbox for email triggers reuses this sign-in | `connections("mail")` and `accessToken` in "a stale access token is refreshed once…"; #280 uses them |
| Emulator tests, offline | every Google test runs against emulate.dev's emulator on loopback |

Other tests: a bot left out is refused; an unknown state and a refused sign-in say so; MIME header injection;
message text from parts; routes (validation, listing, re-sign-in, bots, remove drops the secret).

## Risks and open questions

- The redirect is the loopback callback, which suits Google's Desktop app clients. A gateway on a server (#288) is
  reached from another machine, where 127.0.0.1 isn't the gateway; signing in there needs a public redirect. Noted
  for later; the same limit applies to MCP connectors today.
- Google apps in testing mode issue refresh tokens that last 7 days; the connect steps say to add yourself as a
  test user, and the Sign in button covers expiry.
