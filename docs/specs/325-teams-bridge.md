# #325 Microsoft Teams bridge (Azure Bot, public URL)

Issue: #325 · Milestone: Phase 10 · Requirements: FR-MSG-2 (and the Teams parts of FR-MSG-4, FR-MSG-6, FR-MSG-9)
· Design: [TRD §9](../TRD.md) (10-8) · Builds on: [#318 bridge core](318-bridge-core.md)

## Goal

A bot answers in Microsoft Teams through an Azure Bot registration: Bot Framework activities arrive at the
gateway's public address and are verified before the core sees them, and replies go out through the Bot Connector
REST API. Unlike the other apps, Teams needs an inbound HTTPS endpoint, so without `GATEWAY_PUBLIC_URL` on https
the bridge refuses to start and says why.

## Scope

- In: `server/src/bridges/teams.ts` (factory, adapter, `TeamsHub`, JWT checks, token source); the route
  `POST /bridges/:id/teams/messages` in `http.ts`; registration in `main.ts`; a fake Bot Framework with a test
  signing key (`server/test/fakes/teams.ts`) and `server/test/bridge-teams.test.ts`.
- Out, and where it goes:
  - Markdown conversion and splitting: #320 (Teams renders Markdown with `textFormat: "markdown"`).
  - Downloading inbound files: #320. The adapter reports them as `files` (their download URL as `id`).
  - Sending files: Teams needs a file-consent card in personal chats and SharePoint in channels. `fileBytes` is 0
    and a reply with files says they stay in the bot's workspace. Later issue if wanted.
  - Approval mapping and refusals: #321. The adapter reports card presses as `button` events.
  - Azure Bot setup steps (app registration, messaging endpoint, Teams channel, user ids): #327.

## Design

- **Secrets**: `appId`, `appPassword` (client secret), `tenantId` (the Entra tenant of a single-tenant Azure Bot;
  `botframework.com` for an older multi-tenant one). Client-credentials token from
  `login.microsoftonline.com/<tenant>/oauth2/v2.0/token` with scope `https://api.botframework.com/.default`,
  cached until 5 minutes before it expires. 400/401 → `BridgeAuthError`.
- **Public URL**: `check` throws `BridgeError(NEEDS_PUBLIC_URL)` and `connect` throws `BridgeAuthError` with the
  same words unless `GATEWAY_PUBLIC_URL` is an https URL. The core shows it as the bridge's error and doesn't
  retry. The messaging endpoint to enter in Azure is `teamsEndpoint(publicUrl, bridgeId)`.
- **Inbound** (`TeamsHub`): a running adapter registers a receiver under its bridge id; `connect` gets a token
  (so refused credentials show at once), registers, emits `ready` and holds until abort, then unregisters. The
  route reads the JSON body (normal size limit) and hands it to `hub.receive`. It runs before the gateway's
  token check because Bot Framework can't present one. Its signed JWT is the authorization. No receiver → 503
  (Bot Framework retries).
- **JWT checks** (node:crypto, no library): RS256 only; key by `kid` from the OpenID metadata's `jwks_uri`
  (`login.botframework.com/v1/.well-known/openidconfiguration`), cached 24 h, refetched for an unknown kid at
  most once a minute and shared by all Teams bridges; the key's `endorsements` must include the activity's
  `channelId`; `iss = https://api.botframework.com`, `aud = appId`, `exp`/`nbf` within 5 minutes of skew; the
  `serviceurl` claim must equal the activity's `serviceUrl`. Replies go only to service URLs checked this way.
  Any failure → 401, logged with the reason (never the token).
- **Inbound mapping** (`toInbound`, pure): `message` → `message` (`userId` is the person's Entra object id
  `aadObjectId`, else `from.id`; `<at>Name</at>` → `@Name`; channel threads `…;messageid=<root>` → `chatId` the
  channel and `replyThread` the root; file attachments as `files`); a message whose `value.bridgePayload` is set
  (an Adaptive Card `Action.Submit`) → `button`; `messageUpdate` → `edit` (id `<id>@<timestamp>`);
  `messageDelete` → `delete`; anything else is ignored.
- **Outbound**: `POST {serviceUrl}/v3/conversations/{id}/activities` and `PUT …/activities/{activityId}` with
  `textFormat: "markdown"`. Buttons become one Adaptive Card (1.4) of `Action.Submit` actions with
  `data: {bridgePayload}`, primary → `positive`, danger → `destructive`. An edit without buttons sends no card.
  `replyThread` posts to `<chat>;messageid=<root>`. The service URL is the one the chat's last verified activity
  came from. A chat that hasn't written yet gets a `BridgeError` asking for a first message.
- **Errors**: 429 → `RetryAfterError` (Retry-After); 401 drops the cached token; 403/404/others → `BridgeError`.
- **Limits**: `{textLength: 28000, editIntervalMs: 1000, canEdit: true, fileBytes: 0}`.
- **Abort**: every fetch takes the signal; `connect` resolves and unregisters at once. The key fetch uses its own
  10 s timeout so one request closing doesn't cancel a load others wait on.
- **Dependencies**: none new.

## Interfaces

```ts
export class TeamsHub {
  register(bridgeId: string, receiver): () => void;
  receive(bridgeId: string, authorization: string | undefined, activity: unknown): Promise<{ status; body? }>;
}
export function teamsFactory(opts: { hub: TeamsHub; publicUrl: string | undefined; openIdUrl?; tokenUrl?; now? }): AdapterFactory;
export function teamsEndpoint(publicUrl: string, bridgeId: string): string;
export function toInbound(activity: Record<string, unknown>): BridgeEvent | undefined;
export function toActivity(m: OutMessage): Record<string, unknown>;
```

`HttpDeps.bridges` gains `teams?: TeamsHub`. Route: `POST /bridges/:id/teams/messages` (no gateway token;
Bot Framework JWT) → 200, 401, 503 or 404 when the gateway has no Teams hub.

## Test plan

All in `server/test/bridge-teams.test.ts` against `server/test/fakes/teams.ts`, offline.

| Acceptance criterion (from the issue) | Shown by |
| --- | --- |
| POST /bridges/:id/teams/messages validates the Bot Framework JWT (issuer, audience, published keys) with node:crypto | "a signed activity reaches the core; bad tokens are refused with 401…" (audience, issuer, expiry, nbf, other key, unknown kid, alg none, service URL, endorsement), "POST /bridges/:id/teams/messages needs no gateway token, only the Bot Framework JWT" |
| Refuses to start without an HTTPS GATEWAY_PUBLIC_URL and says why in the app | "check needs an https public URL…", "without an https public URL the bridge doesn't start and says why" |
| Replies, updates and Adaptive Card approvals through the connector REST API | "replies, updates and Adaptive Card buttons go through the connector; a card press comes back", "channel threads, edits, deletes and files map both ways; a 429 is RetryAfterError" |
| Fake connector with a test signing key; tests offline | `server/test/fakes/teams.ts` (RSA key made per run); no network |

## Risks and open questions

- `tenantId` is required. New Azure Bots are single-tenant. Older multi-tenant ones enter `botframework.com`.
- Sovereign clouds (GCC High, DoD, China) use other issuers and login hosts; not supported.
- The allow list uses Entra object ids (`aadObjectId`), which people can find in Entra or Teams admin. The setup
  guide (#327) should say so.
- Service URLs are remembered in memory: after a gateway restart, the first reply in a chat waits for a message
  from it. Replies always answer a message, so this shouldn't show in practice.
