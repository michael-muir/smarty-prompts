# #339 Settings › Bridges: share a bridge with the team

Issue: #339 · Milestone: Phase 10 · Messaging bridges · Requirements: FR-MSG-8 · Follows: #319, #326

## Goal

A bridge's owner can share it with the team from Settings › Bridges. The gateway already takes
`PATCH /bridges/:id {visibility}` from the owner only (#319); the page had a hidden `onShare` prop nobody passed.

## Scope

- In: a `setBridgeShared` gateway call and IPC channel, App passing `onShare`, the switch shown only to the
  bridge's owner on a team with someone else, the list read again after a change, a review scene.
- Out: changing who may share (the gateway's rule stays), a confirm dialog (a bridge holds no secrets that go
  to other people; its tokens never leave the gateway).

## Design

- `GatewayClient.setBridgeShared(id, shared)` sends `PATCH /bridges/:id` with `{ visibility: "team" | "private" }`
  and resolves with the `PublicBridge`. `gateway-calls.ts`, `calls.ts` and the IPC validators gain the call.
- `showsBridgeShare(bridge, team)` in `bridge-view.ts`: true only when the viewer is on a team of two or more
  and `bridge.ownerId` is their id, matching the bot panel's share switch (owner only, not admins).
- `BridgesPage` shows the existing "Share with the team" switch per bridge when `onShare` is passed and
  `showsBridgeShare` holds. After a change it puts the answer in the row and reads the list again.
- `App.tsx` passes `onShare={(id, shared) => call("setBridgeShared", id, shared)}`.

## Interfaces

```ts
setBridgeShared: { args: [id: string, shared: boolean]; result: PublicBridge };
export function showsBridgeShare(bridge: PublicBridge, team: TeamView | undefined): boolean;
```

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| `setBridgeShared` sends `PATCH /bridges/:id {visibility}` | `client: setBridgeShared sends the bridge's new visibility` (server/test/gateway-client.test.ts); `ipc.test.ts` validators |
| App passes `onShare` | Review scene `bridge-share-team` shows the switch through the real App |
| Switch only for the owner, on a team of two or more | `the share switch shows only to the bridge's owner…` (packages/ui/test/bridges.test.ts) |
| The list is read again after a change | `BridgesPage` `share` calls `reload()`; manual check in the review scene |
| Screenshots, dark and light | `bridge-share-team` scene, embedded in the PR |

## Risks and open questions

- None: the gateway enforces the owner rule, the switch only hides what it would refuse.
