# #290 Microsoft connectors: Outlook, Calendar, OneDrive

Issue: #290 · Milestone: Phase 9 · Requirements: FR-INT-1 · Design: TRD §8 (9-11) · Builds on: #289

## Goal

A person connects their Microsoft account (personal or work) with their own app registration, and bots can search,
read and draft Outlook mail, send mail, list and add Calendar events, and search and read OneDrive files through
Microsoft Graph. Sending and adding always ask first.

## Scope

- In: `server/src/integrations/own-app/microsoft.ts` on #289's own-app layer; wiring in `main.ts`; our own
  identity + Graph emulator for tests; the setup steps (already in the connect form from #289).
- Out: the Outlook `MailSource` (#280, other track); shared mailboxes, Teams, SharePoint sites; Office documents
  as text (Word/PowerPoint need conversion; only text-like files are read).

## Design

- Public client: no client secret is kept or sent (the token endpoint rejects one from a public client); PKCE S256
  carries the proof. Scopes: `openid email offline_access User.Read` plus Mail.ReadWrite + Mail.Send (mail),
  Calendars.ReadWrite (calendar), Files.Read (files), asked per group as for Google. `prompt=select_account`.
- Redirect: an app registration's "Mobile and desktop applications" platform with `http://localhost/oauth/callback`.
  For loopback addresses Microsoft ignores the port, so the gateway sends `http://localhost:<webhook port>/oauth/
  callback`; the browser reaches the webhook listener on 127.0.0.1 (the same callback route as #289).
- Endpoints: authority `https://login.microsoftonline.com/common` (v2.0 authorize/token) and Graph
  `https://graph.microsoft.com/v1.0/`. `MICROSOFT_LOGIN_BASE` + `MICROSOFT_GRAPH_BASE` point both at an emulator.
- Tools: `outlook_search` (`$search`, or newest first), `outlook_read` (HTML bodies as plain text),
  `outlook_draft` (doesn't ask: stays in Drafts), `outlook_send` (asks; `sendMail`, saved to Sent Items),
  `calendar_list` (`calendarView`, next 30 days by default), `calendar_create` (asks; times sent in UTC),
  `onedrive_search` (`root/search(q='…')`), `onedrive_read` (text, Markdown, CSV, JSON).
- Errors from Graph are shown by their message; tokens are redacted from every result, as in #289; a 401 refreshes
  once and retries.

## Emulator

`server/test/emulators/microsoft/server.ts`. emulate.dev's Microsoft emulator covers Entra sign-in and only `/me`
in Graph, and its token endpoint fails for a public client without a secret (checked with emulate 0.15.0), so
this one is ours: authorize (client and redirect checked, loopback port ignored, PKCE required, can deny), token
(code + S256 verifier, refresh with rotation, rejects a client secret), and the Graph calls above with bearer
checks and in-memory state.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| OAuth 2.0 + PKCE with the person's client ID; tokens in the vault | `microsoft-connector.test.ts` "a public client's PKCE sign-in…" (no secret kept or sent, tokens only in the secret store) |
| Outlook mail, Calendar and OneDrive tools; send and create ask | "Outlook search, read and draft run; send asks…", "Calendar list runs, create asks; OneDrive search and read" |
| Outlook mailbox for email triggers reuses this sign-in | "a token the service stopped taking is refreshed…" (`connections("mail")`, `accessToken`) |
| Emulator tests, offline | our identity + Graph emulator on loopback |

Other tests: a refused sign-in; HTML to text; UI form (no secret for Microsoft, setup steps name the redirect).

## Risks and open questions

- Not tried against the real service (never called). The redirect and scopes follow Microsoft's documentation for
  public desktop clients; the first real sign-in is the check.
- Browsers resolve `localhost` to `::1` first on some systems and fall back to 127.0.0.1; if one doesn't, the
  sign-in page doesn't load and the person sees a browser error.
