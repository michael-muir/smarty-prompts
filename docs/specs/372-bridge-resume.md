# #372 Bridged runs across a restart

Issue: #372 · Milestone: Phase 12 · Requirements: FR-RUN-6, FR-RUN-8 · Design: TRD §11 (12-4)

## Goal

A run started from a messaging app and cut off by a restart carries on, and its reply and approval cards go back to
the chat the message came from, as they would have without the restart.

## Scope

- In: the chat on a bridged message's `via`, a gateway hook for resumed bridged runs, `BridgeManager.followResumed`,
  the sink's `resumed` handler, the `main.ts` wiring, a restart-harness test with the fake app.
- Out: routines (#371), the app's notice and Settings (#373). Held messages of a closed window (#351) stay in memory
  as before.

## Design

- **Which chat.** The sink now keeps `chatId` and `replyThread` on the message's `via` (`BridgeSender`), with the
  bridge id it already had. A message saved before this change has no chat; then the chat of the cut run's saved
  cards (#345, `BridgeCards.chatOf`) is used, and with neither nothing is streamed (the reply stays in the app).
- **Hook.** `Gateway.subscribeResumes(listener)` hears every resumed run (auto, manual or by an orphaned card's
  answer) whose cut run's `user_message` has `via`, with the new run id, `resumes`, `via`, thread and a `done`
  promise. It is called inside `resumeRun`'s `record` step, before the resumed run writes anything, so the whole
  reply is heard. A listener that throws is logged and never stops the resume; a resume that fails to start settles
  `done`.
- **Manager.** `followResumed(run)` finds the running bridge `via.bridgeId` and, if the chat is still linked, hands
  the sink a replier for it (the same paced outbound queue as a reply to a message).
- **Sink.** `resumed` opens a `ReplyStream` on the new run id and posts its approval cards as for a new message.
  Entries of the cut run are passed to the cards too, so an orphaned card answered from the chat or the app (#370)
  has its post edited to show the answer. When the run ends, the stream finishes and its cards stop listening.
- **Answering from the chat** already reaches `answerApproval`, which resumes the run (#370); with the hook, that
  resume's reply now reaches the chat.

## Interfaces

- `types.ts`: `BridgeSender` adds `chatId?`, `replyThread?`.
- `gateway.ts`: `ResumedRun`, `subscribeResumes(listener): () => void`.
- `bridges/manager.ts`: `BridgeSink.resumed?(bridge, run, replyTo)`, `BridgeManager.followResumed(run)`.
- `bridges/approvals.ts`: `BridgeCards.chatOf(bridgeId, runId)`.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| A bridged run cut off by a crash is resumed and its reply streams to the chat | `restart: a bridged run cut off by a crash is resumed and its reply streams back to the chat` |
| An orphaned card answered from the chat resumes the run; the reply reaches the chat; the card shows its answer | `restart: an orphaned card answered from the chat resumes the run, …` |

Both use the restart harness (#374) with the fake app adapter.

## Risks and open questions

- A chat unlinked during the downtime gets nothing; the reply is in the app.
