# #306 OAuth sign-in on a self-hosted gateway

Issue: #306 · Milestone: Phase 9 follow-up · Refines: TRD §8 (Google and Microsoft, connected apps) · Requirements:
FR-INT-1 (connect apps safely), self-hosting (docs/self-host.md)

## Goal

Google, Microsoft and custom (MCP) app sign-ins work when the gateway runs on another machine. Today the browser is
sent back to `127.0.0.1`/`localhost`, which is the person's own computer, not the server.

## Scope

- In (owner decision, 2026-12-03, "both"):
  - When `GATEWAY_PUBLIC_URL` is set, every sign-in (Google, Microsoft, MCP) comes back to
    `<GATEWAY_PUBLIC_URL>/oauth/callback`, served by the gateway's main listener (the one Caddy proxies). Without
    it, the loopback redirects stay exactly as they are.
  - The connect form shows the exact redirect URL to register, and the setup steps match it (Google needs a Web
    application client for an HTTPS redirect; a Desktop app client only allows loopback).
  - Sign-ins in flight are bound to the person who started them and expire (10 minutes, single use).
  - Device code as a fallback, only where it works: Microsoft. Google's device flow doesn't allow the Gmail,
    Calendar or Drive scopes we ask for, and MCP authorization has no device grant, so neither offers it.
  - docs/self-host.md explains both.
- Out: first-party (our own) OAuth apps; device code for Google's limited scopes (no tool group fits them).

## Design

- `main.ts` works out one place for redirects: `GATEWAY_PUBLIC_URL` + `/oauth/callback` when set, else the
  existing loopback per service (`127.0.0.1` for Google, `localhost` for Microsoft, `127.0.0.1` base for MCP).
- `http.ts`: the callback page logic moves into `answerOAuthCallback(req, res, deps, caller)`, shared by the
  webhook listener (loopback) and, before the auth check, the main listener's `GET /oauth/callback`. The main
  listener passes the account id of a cookie session, if the browser has one.
- Binding: `OwnAppIntegrations` and `PendingSignIns` (MCP) record `by` (the account id of the person who started
  the sign-in, or none for the local app). A callback whose browser is signed in as someone else is refused and
  the sign-in is used up. A browser with no session is accepted: the 192-bit state was only handed to the person
  who started it, over their authenticated API, works once, and lasts 10 minutes. (The desktop app opens the
  system browser, which has no gateway session, so requiring one would break it.)
- Device code (RFC 8628) in `own-app/oauth.ts`: `startDeviceCode` posts to the device authorization endpoint;
  `pollDeviceCode` posts the device-code grant, honouring `authorization_pending`, `slow_down` and the expiry.
  `OwnAppIntegrations.startDeviceSignIn(id, by)` starts it and polls in the background with an `AbortSignal`
  (stopped by a newer start, removal, expiry, or shutdown); `deviceSignIn(id)` says how it's going. Only services
  whose `OwnAppUrls.device` is set offer it (Microsoft).

## Interfaces

- `GET /integrations/sources` adds `signIn: { redirects: { google?: string; microsoft?: string }; deviceCode:
  ("google" | "microsoft")[]; public: boolean }`.
- `POST /integrations/connections/:provider/:id/device-sign-in` → `{ userCode, verificationUri, expiresAt }`.
- `GET /integrations/connections/:provider/:id/device-sign-in` → `{ status: "none" | "waiting" | "done" | "failed",
  message? }`.
- Gateway calls `startDeviceSignIn`, `deviceSignInStatus`.
- `GET /oauth/callback` on the main listener (no auth; the state is the capability).

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Google, Microsoft and MCP sign-ins come back to the public URL | `self-hosted-oauth.test.ts`: "Google sign-in returns to the public callback", "Microsoft …", "an MCP connector's sign-in …" (emulators) |
| Local runs keep loopback | existing `google-connector`, `microsoft-connector`, `connectors` tests unchanged |
| Redirect URL shown in the connect dialog | `integrations-view` unit test for the steps; screenshot in the PR |
| State bound to the person and expiring | "a callback from another person's browser is refused", "an expired sign-in is refused" |
| Device code where supported | "Microsoft device-code sign-in" (emulator: pending, slow_down, success), "Google offers no device code" |

## Risks and open questions

- A person who opens someone else's sign-in link in a browser with no session could finish it; the state is
  unguessable and only sent to the starter, so this needs the link itself to leak.
