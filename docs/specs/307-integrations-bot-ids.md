# #307 /integrations shows every connection's bot ids to all team members

Issue: #307 · Follow-up to #284 (PR #296)

## Goal

`GET /integrations/connections` lists, for each connection, only the bot ids the caller can see.

## Scope

- In: the connection listing and the `PUT /integrations/connections/:provider/:id/bots` response.
- Out: who may change integrations at all (unchanged).

## Design

`IntegrationRouteDeps` gains an optional `seesBot(id)`; `http.ts` passes `acl.bot(id)` from `TeamAccess`. Left
out (local mode, existing tests) every bot is visible, so nothing changes there. Bot lists (`null` still means
every bot) are filtered through it in the listing and in the PUT response. On PUT, ids already on the
connection that the caller can't see are kept: the caller never saw them, so dropping them would silently cut
another person's bot off.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| A member doesn't get another person's private bot id | `integrations-access.test.ts` |
| Local mode unchanged | same test, deps without `seesBot` |
| A member's edit keeps bots they can't see | same test, PUT then store check |

## Risks and open questions

- None known.
