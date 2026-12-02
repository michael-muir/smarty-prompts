# Cancellable gateway calls from the UI

Issue: open finding on #272 (Teach a task UI) · Builds on #264

## Goal

A long gateway call started by the UI can be stopped: aborting it ends the fetch, and the gateway's request
`AbortSignal` fires, so the work behind it (the teach draft's model call) stops too.

## Scope

- In: an optional `GatewayPort.callAbortable(signal, name, ...args)`; a `signal` passed through `runCall` and the
  shared call table; desktop IPC with a call id the renderer can cancel; the web and mobile shells; `teachDraft`
  taking the signal; the teach dialog aborting its draft when it closes.
- Out: other calls take the signal only when they need it (each handler opts in by reading its third argument).

## Design

- `packages/client/src/calls.ts`: each handler is `(client, args, signal?)`; `runCall` passes `signal`.
  `teachDraft` hands it to `GatewayClient.teachDraft`, which hands it to `fetch`. A closed connection fires the
  gateway's `gone` signal (already in `http.ts`), which aborts `completeSimple`.
- Contracts: `GatewayPort.callAbortable?<K>(signal, name, ...args)`. Optional, so a shell without it still works;
  the UI's `callWithSignal` falls back to `call` (the answer is then just dropped, as before).
- Desktop: the renderer sends `gateway:call` with a third argument, a call id (checked: 1 to 64 characters), and
  `gateway:call-cancel` with that id on abort. Main keeps an `AbortController` per sender and id, passes its
  signal to the handler, and drops it when the call ends or the window is destroyed.
- Web and mobile: `callAbortable` runs the call with the signal directly.
- An aborted call answers `{ok: false, error: {message: "Stopped.", status: 0}}`.

## Test plan

| Criterion | Shown by |
| --- | --- |
| Aborting ends the fetch and the gateway's work | `server/test/teach.test.ts` "a client that goes away stops the draft's model call" (the emulator's slow answer is never read) |
| Desktop IPC passes the id and cancels | `app/test/desktop-platform.test.ts` (callAbortable sends the id, abort sends cancel); `ipc.test.ts` checks the id |
| Client honours the signal | `packages/client` test: `runCall` with an aborted signal rejects without a response |
| Teach dialog aborts on close | manual: Stop, then Cancel while "Writing the steps…"; the gateway log shows the draft stopped |
