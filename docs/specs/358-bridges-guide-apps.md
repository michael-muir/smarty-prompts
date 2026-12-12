# #358 Bridges guide: WhatsApp, Matrix and Signal

Issue: #358 · Milestone: Phase 11 · More chat apps · Requirements: FR-MSG2-9 · Design: [TRD §10](../TRD.md) (11-8)

## Goal

`docs/bridges.md` explains how to set up the three new bridges and what their limits mean for bots.

## Scope

- In: WhatsApp (Meta app, Cloud API, phone number ID, system-user token, app secret, webhook URL and verify token,
  `messages` field, template approval, the 24-hour window); Matrix (bot account, access token, inviting, why
  encrypted rooms aren't supported); Signal (compose service, linking by QR, risks, plain-text replies, number and
  group IDs); an ID formats table for every app; troubleshooting rows. The Slack name scopes were already added by #356.
- Out: the self-hosting guide's Signal section (#355, merged).

## Design

Sections follow the existing per-app pattern (numbered setup, then user and chat IDs). They describe the UI as built
in #357 (verify token pre-filled; webhook URL and token with Copy under **Manage**; **Link a new number**; the
"I've secured the Signal server myself" checkbox) and the adapters as merged (WhatsApp user IDs are digits without `+`).

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| WhatsApp setup and the 24-hour window | Manual: `docs/bridges.md` › WhatsApp, The 24-hour window |
| Matrix bot account, token, invite, no encrypted rooms | Manual: › Matrix |
| Signal compose, linking, risks, IDs | Manual: › Signal |
| Slack scopes for channel names | Manual: › Slack step 3 (from #356) and the troubleshooting row |
| Each app's ID formats | Manual: › ID formats |

## Risks and open questions

- Meta's console labels change often; the steps name the sections rather than exact buttons where they can.
