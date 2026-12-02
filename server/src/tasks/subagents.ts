// Helpers (subagents, #260): a child run on the same bot with a goal and some of the parent's tools, sharing its
// approval cards and its Stop.
import type { AgentProvider, RunCallbacks, RunOutcome, RunRequest, SubagentResult } from "../types.ts";

export const DELEGATE_TOOL = "delegate";
export const MAX_GOAL = 4000;

/** What the gateway does with a helper's result: one transcript entry. */
export type RecordSubagent = (goal: string, tools: readonly string[], result: SubagentResult) => void;

const HELPER_NOTE =
  "You are a helper another assistant started for one goal. Do it with the tools you have, without asking the " +
  "user anything you can work out yourself, then reply with a short summary of what you did and found.";

/** Runs `req` on `provider` with the means to start helpers. */
export function withSubagents(
  provider: AgentProvider,
  req: RunRequest,
  cb: RunCallbacks,
  record: RecordSubagent,
): Promise<RunOutcome> {
  return provider.run(
    { ...req, subagents: { run: (goal, tools, signal) => runHelper(provider, req, cb, record, goal, tools, signal) } },
    cb,
  );
}

async function runHelper(
  provider: AgentProvider,
  parent: RunRequest,
  cb: RunCallbacks,
  record: RecordSubagent,
  goal: string,
  tools: readonly string[],
  signal: AbortSignal,
): Promise<SubagentResult> {
  const allowed = [...new Set(tools)].filter((t) => t !== DELEGATE_TOOL);
  // A fresh conversation on the same computer: no session, no checkpoint, no helpers of its own.
  const {
    sessionId: _session,
    resumeAt: _resume,
    costBase: _cost,
    resuming: _resuming,
    subagents: _helpers,
    ...base
  } = parent;
  const stop = AbortSignal.any([parent.signal, signal]);
  const texts = new Map<string, string>();
  let last = "";
  let result: SubagentResult;
  try {
    const outcome = await provider.run(
      {
        ...base,
        prompt: goal,
        allowedTools: allowed,
        instructions: [parent.instructions, HELPER_NOTE].filter(Boolean).join("\n\n"),
        signal: stop,
      },
      {
        // Only its words are kept, for the summary; the parent's run records nothing else of it.
        emit: (ev) => {
          if (ev.type === "text_delta") texts.set(ev.blockId, (texts.get(ev.blockId) ?? "") + ev.text);
          else if (ev.type === "text") texts.set(ev.blockId, ev.text);
          else return;
          last = ev.blockId;
        },
        // The same approval policy, on the parent's cards in the same chat.
        requestApproval: (r, s) => cb.requestApproval(r, s),
        ...(cb.requestChoice ? { requestChoice: cb.requestChoice.bind(cb) } : {}),
        ...(cb.requestCard ? { requestCard: cb.requestCard.bind(cb) } : {}),
      },
    );
    const said = (texts.get(last) ?? "").trim();
    result = stop.aborted
      ? { state: "interrupted", summary: said || "The helper was stopped." }
      : outcome.status === "finished"
        ? { state: "finished", summary: said || "The helper finished without a summary." }
        : outcome.status === "interrupted"
          ? { state: "interrupted", summary: said || "The helper was stopped." }
          : { state: "failed", summary: outcome.error ?? "The helper failed." };
  } catch (err) {
    result = stop.aborted
      ? { state: "interrupted", summary: "The helper was stopped." }
      : { state: "failed", summary: err instanceof Error ? err.message : String(err) };
  }
  try {
    record(goal, allowed, result);
  } catch (err) {
    console.error("Couldn't record a helper's result:", err);
  }
  return result;
}
